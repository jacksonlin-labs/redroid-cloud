package domain

import (
	"bytes"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func testSeed(fill byte) []byte {
	seed := make([]byte, IdentitySeedBytes)
	for index := range seed {
		seed[index] = fill + byte(index)
	}
	return seed
}

// The property the whole design hangs on. A rebuild that mints a new serial and
// a new MAC looks, to anything the instance is signed in to, like the user
// swapped hardware - which is a worse outcome than never spoofing at all.
func TestDeriveIdentityIsStableForTheSameSeed(t *testing.T) {
	profile := validDeviceProfile()

	first, err := DeriveIdentity("ins-abc123", profile, testSeed(7))
	if err != nil {
		t.Fatalf("derive: %v", err)
	}
	for range 5 {
		again, err := DeriveIdentity("ins-abc123", profile, testSeed(7))
		if err != nil {
			t.Fatalf("derive: %v", err)
		}
		if !sameDerivedFields(again, first) {
			t.Fatalf("identity changed for an unchanged seed:\n%+v\n%+v",
				first, again)
		}
	}
}

func TestDeriveIdentityDiffersPerInstance(t *testing.T) {
	profile := validDeviceProfile()

	left, err := DeriveIdentity("ins-aaaaaa", profile, testSeed(1))
	if err != nil {
		t.Fatalf("derive: %v", err)
	}
	right, err := DeriveIdentity("ins-bbbbbb", profile, testSeed(2))
	if err != nil {
		t.Fatalf("derive: %v", err)
	}

	for _, pair := range [][2]string{
		{left.Serial, right.Serial},
		{left.WiFiMAC, right.WiFiMAC},
		{left.BluetoothMAC, right.BluetoothMAC},
		{left.AndroidID, right.AndroidID},
		{left.AdvertisingID, right.AdvertisingID},
	} {
		if pair[0] == pair[1] {
			t.Errorf("two instances share %q", pair[0])
		}
	}
}

// Same seed, different instance: the instance ID is the salt, so even a leaked
// or duplicated seed cannot collapse two instances onto one identity.
func TestDeriveIdentitySaltsWithTheInstanceID(t *testing.T) {
	profile := validDeviceProfile()
	seed := testSeed(3)

	left, err := DeriveIdentity("ins-aaaaaa", profile, seed)
	if err != nil {
		t.Fatalf("derive: %v", err)
	}
	right, err := DeriveIdentity("ins-bbbbbb", profile, seed)
	if err != nil {
		t.Fatalf("derive: %v", err)
	}
	if left.Serial == right.Serial {
		t.Fatal("the same seed produced the same serial on two instances")
	}
}

func TestDeriveIdentityRespectsProfileFormats(t *testing.T) {
	profile := validDeviceProfile()

	identity, err := DeriveIdentity("ins-abc123", profile, testSeed(5))
	if err != nil {
		t.Fatalf("derive: %v", err)
	}
	if len(identity.Serial) != profile.Spec.SerialLength {
		t.Errorf("serial length = %d, want %d",
			len(identity.Serial), profile.Spec.SerialLength)
	}
	if !regexp.MustCompile(`^[0-9A-Z]+$`).MatchString(identity.Serial) {
		t.Errorf("serial %q leaves the alnum-upper charset", identity.Serial)
	}
	// A MAC whose OUI belongs to no vendor is itself a signal, so the profile's
	// prefix has to survive derivation.
	if !strings.HasPrefix(identity.WiFiMAC, profile.Spec.MACPrefix+":") {
		t.Errorf("wifi MAC %q lost the OUI %q",
			identity.WiFiMAC, profile.Spec.MACPrefix)
	}
	if !regexp.MustCompile(`^[0-9a-f]{16}$`).MatchString(identity.AndroidID) {
		t.Errorf("android ID %q is not 16 hex digits", identity.AndroidID)
	}
	if !regexp.MustCompile(
		`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`,
	).MatchString(identity.AdvertisingID) {
		t.Errorf("advertising ID %q is not UUID-shaped", identity.AdvertisingID)
	}
}

func TestDeriveIdentityWithoutOUIStillLooksAssigned(t *testing.T) {
	profile := validDeviceProfile()
	profile.Spec.MACPrefix = ""

	identity, err := DeriveIdentity("ins-abc123", profile, testSeed(9))
	if err != nil {
		t.Fatalf("derive: %v", err)
	}
	parsed, err := strconv.ParseUint(identity.WiFiMAC[:2], 16, 8)
	if err != nil {
		t.Fatalf("parse first octet: %v", err)
	}
	first := byte(parsed)
	if first&0b1 != 0 {
		t.Error("first octet has the multicast bit set")
	}
	if first&0b10 != 0 {
		t.Error("first octet is marked locally administered")
	}
}

func TestDeriveIdentityRejectsBadInput(t *testing.T) {
	profile := validDeviceProfile()

	if _, err := DeriveIdentity("ins-abc123", profile, testSeed(1)[:8]); err == nil {
		t.Error("expected a short seed to be rejected")
	}
	if _, err := DeriveIdentity("../etc", profile, testSeed(1)); err == nil {
		t.Error("expected an unsafe instance ID to be rejected")
	}
	broken := profile
	broken.Spec.Model = "Pixel\u00a08" // U+00A0, not a space
	if _, err := DeriveIdentity("ins-abc123", broken, testSeed(1)); err == nil {
		t.Error("expected an invalid profile to be rejected")
	}
}

func TestNewIdentitySeedIsFreshAndFullWidth(t *testing.T) {
	first, err := NewIdentitySeed()
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	second, err := NewIdentitySeed()
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	if len(first) != IdentitySeedBytes {
		t.Fatalf("seed width = %d, want %d", len(first), IdentitySeedBytes)
	}
	if bytes.Equal(first, second) {
		t.Fatal("two seeds came back identical")
	}
}

// sameDerivedFields compares what derivation produced. InstanceIdentity holds
// the seed as a slice and so is not comparable with ==, and comparing the seed
// would not test anything: it is an input.
func sameDerivedFields(left, right InstanceIdentity) bool {
	return left.Serial == right.Serial &&
		left.WiFiMAC == right.WiFiMAC &&
		left.BluetoothMAC == right.BluetoothMAC &&
		left.AndroidID == right.AndroidID &&
		left.AdvertisingID == right.AdvertisingID
}
