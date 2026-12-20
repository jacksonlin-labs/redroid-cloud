package domain

import (
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// IdentitySeedBytes is the width of the per-instance secret every derived
// identifier comes from.
const IdentitySeedBytes = 32

// InstanceIdentity is the half of a device's identity that must be unique per
// instance and, just as importantly, *stable* across rebuilds. Every field is
// derived deterministically from Seed, so restart, rebuild and image swap all
// reproduce the same device. Regenerating these on every rebuild would make a
// routine operation look like a hardware swap to whatever the instance is
// signed in to, which is worse than not spoofing them at all.
type InstanceIdentity struct {
	InstanceID    string `json:"instanceId"`
	ProfileID     string `json:"profileId"`
	Seed          []byte `json:"-"`
	Serial        string `json:"serial"`
	WiFiMAC       string `json:"wifiMac"`
	BluetoothMAC  string `json:"bluetoothMac"`
	AndroidID     string `json:"androidId"`
	AdvertisingID string `json:"advertisingId"`
}

var derivedSerialPattern = regexp.MustCompile(`^[0-9A-Z]{6,24}$`)

// NewIdentitySeed mints the secret an instance keeps for its whole life. It is
// generated once at creation, survives reset, and dies with the instance.
func NewIdentitySeed() ([]byte, error) {
	seed := make([]byte, IdentitySeedBytes)
	if _, err := rand.Read(seed); err != nil {
		return nil, fmt.Errorf("generate identity seed: %w", err)
	}
	return seed, nil
}

// DeriveIdentity expands the seed into the identifiers. The salt is the
// instance ID so that two instances which somehow shared a seed would still
// differ, and the info string names the field so no two fields can collide.
func DeriveIdentity(
	instanceID string,
	profile DeviceProfile,
	seed []byte,
) (InstanceIdentity, error) {
	if !safeIdentifier.MatchString(instanceID) {
		return InstanceIdentity{}, errors.New("instance ID is invalid")
	}
	if len(seed) != IdentitySeedBytes {
		return InstanceIdentity{}, fmt.Errorf(
			"identity seed must be %d bytes",
			IdentitySeedBytes,
		)
	}
	if err := profile.Validate(); err != nil {
		return InstanceIdentity{}, err
	}
	expand := func(info string, length int) ([]byte, error) {
		return hkdf.Key(sha256.New, seed, []byte(instanceID), info, length)
	}

	serialBytes, err := expand("serial", profile.Spec.SerialLength)
	if err != nil {
		return InstanceIdentity{}, fmt.Errorf("derive serial: %w", err)
	}
	wifiBytes, err := expand("wifi-mac", 6)
	if err != nil {
		return InstanceIdentity{}, fmt.Errorf("derive wifi MAC: %w", err)
	}
	bluetoothBytes, err := expand("bluetooth-mac", 6)
	if err != nil {
		return InstanceIdentity{}, fmt.Errorf("derive bluetooth MAC: %w", err)
	}
	androidBytes, err := expand("android-id", 8)
	if err != nil {
		return InstanceIdentity{}, fmt.Errorf("derive android ID: %w", err)
	}
	advertisingBytes, err := expand("advertising-id", 16)
	if err != nil {
		return InstanceIdentity{}, fmt.Errorf("derive advertising ID: %w", err)
	}

	identity := InstanceIdentity{
		InstanceID: instanceID,
		ProfileID:  profile.ID,
		Seed:       seed,
		Serial: encodeSerial(
			serialBytes,
			serialCharsets[profile.Spec.SerialCharset],
		),
		WiFiMAC:       encodeMAC(wifiBytes, profile.Spec.MACPrefix),
		BluetoothMAC:  encodeMAC(bluetoothBytes, profile.Spec.MACPrefix),
		AndroidID:     hex.EncodeToString(androidBytes),
		AdvertisingID: encodeUUID(advertisingBytes),
	}
	if err := identity.Validate(); err != nil {
		return InstanceIdentity{}, err
	}
	return identity, nil
}

// Validate guards the one field that leaves the platform: the serial reaches
// Android through androidboot.serialno, and the boot argument parser has the
// same no-space rule everything else here does.
func (identity InstanceIdentity) Validate() error {
	if !derivedSerialPattern.MatchString(identity.Serial) {
		return errors.New("derived serial is not 6-24 uppercase alphanumerics")
	}
	return nil
}

// encodeSerial maps bytes onto the profile's alphabet. The modulo bias this
// carries is irrelevant: the goal is a plausible, stable, collision-unlikely
// string, not a uniform random one.
func encodeSerial(source []byte, charset string) string {
	var builder strings.Builder
	builder.Grow(len(source))
	for _, value := range source {
		builder.WriteByte(charset[int(value)%len(charset)])
	}
	return builder.String()
}

// encodeMAC keeps the vendor OUI when the profile carries one - a MAC whose
// prefix belongs to no known vendor is itself a signal. Without a prefix it
// clears the multicast and locally-administered bits so the address at least
// looks like a real assigned one.
func encodeMAC(source []byte, prefix string) string {
	octets := make([]byte, 6)
	copy(octets, source)
	if prefix != "" {
		parts := strings.Split(prefix, ":")
		for index, part := range parts {
			decoded, err := hex.DecodeString(part)
			if err != nil || len(decoded) != 1 {
				continue
			}
			octets[index] = decoded[0]
		}
	} else {
		octets[0] &^= 0b11
	}
	parts := make([]string, 0, len(octets))
	for _, octet := range octets {
		parts = append(parts, fmt.Sprintf("%02x", octet))
	}
	return strings.Join(parts, ":")
}

// encodeUUID shapes 16 bytes into the version-4 layout Google's advertising ID
// uses. It is derived rather than random, but nothing reads the version bits
// for entropy - they read them for shape.
func encodeUUID(source []byte) string {
	octets := make([]byte, 16)
	copy(octets, source)
	octets[6] = (octets[6] & 0x0f) | 0x40
	octets[8] = (octets[8] & 0x3f) | 0x80
	encoded := hex.EncodeToString(octets)
	return strings.Join([]string{
		encoded[0:8], encoded[8:12], encoded[12:16], encoded[16:20],
		encoded[20:32],
	}, "-")
}
