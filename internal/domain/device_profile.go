package domain

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// DeviceProfile is a shared machine template: the part of a device's identity
// that many instances can legitimately have in common - which phone it claims
// to be. The part that must differ per instance - serial, MAC, Android ID -
// lives in InstanceIdentity, derived from a per-instance seed.
//
// The shape of this type is dictated by one constraint that was measured
// rather than assumed: reDroid's boot property override splits values on ASCII
// space and offers no escape at all. Quoting, \x20 and %20 all arrive literal;
// `ro.product.model=Pixel 8` arrives as `Pixel`. See
// docs/platform/reports/2026-08-29-设备身份与Agent接入调研.md.
type DeviceProfile struct {
	ID     string            `json:"id"`
	Name   string            `json:"name"`
	Spec   DeviceProfileSpec `json:"spec"`
	Status string            `json:"status"`
}

// DeviceProfileSpec carries the fields a real build.prop derives everything
// else from. The fingerprint is deliberately *not* a field: it is computed by
// Fingerprint(), so a profile whose fingerprint disagrees with its brand and
// build ID cannot be expressed. A contradiction between those fields is itself
// a fingerprint, and validating for it after the fact is weaker than making it
// unrepresentable.
type DeviceProfileSpec struct {
	Brand        string `json:"brand"`
	Manufacturer string `json:"manufacturer"`
	Model        string `json:"model"`
	Device       string `json:"device"`
	ProductName  string `json:"productName"`
	// AndroidRelease is checked against the image catalog entry at create time
	// rather than rendered: ro.build.version.release must keep describing the
	// Android that is actually running.
	AndroidRelease  string `json:"androidRelease"`
	BuildID         string `json:"buildId"`
	Incremental     string `json:"incremental"`
	SecurityPatch   string `json:"securityPatch"`
	SoCManufacturer string `json:"socManufacturer,omitempty"`
	SoCModel        string `json:"socModel,omitempty"`
	Board           string `json:"board,omitempty"`
	Platform        string `json:"platform,omitempty"`
	// Hardware becomes ro.hardware and ro.boot.hardware. It can only be carried
	// by the image layer: setting it in the boot arguments leaves surfaceflinger
	// restarting forever, because that is where HAL module names get resolved.
	// Empty leaves reDroid's own value alone.
	Hardware      string `json:"hardware,omitempty"`
	SerialCharset string `json:"serialCharset"`
	SerialLength  int    `json:"serialLength"`
	// MACPrefix is an OUI like "a4:50:46". Empty means derive all six bytes.
	MACPrefix string `json:"macPrefix,omitempty"`
}

// propValuePattern accepts printable ASCII, spaces included.
//
// A space used to be refused outright, because reDroid's boot argument parser
// truncates a value there and offers no escape. It is allowed now because the
// image layer carries such values through resetprop instead - see
// IdentityFile, and third_party/redroid/. What is still refused is anything
// outside printable ASCII, which is what keeps U+00A0 out: it survives the
// parser and renders like a space, but it is not one, so any server-side
// equality check on the value fails. That is worse than not spoofing at all.
var propValuePattern = regexp.MustCompile(`^[\x20-\x7e]{1,255}$`)

var (
	androidReleasePattern = regexp.MustCompile(`^[0-9]+(\.[0-9]+){0,2}$`)
	securityPatchPattern  = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)
	macPrefixPattern      = regexp.MustCompile(`^[0-9a-f]{2}(:[0-9a-f]{2}){2}$`)
)

// serialCharsets is closed on purpose. A serial is one of the few identifiers
// a detector can pattern-match against a known vendor format, so an operator
// typing an arbitrary alphabet in is more likely to produce a tell than a fit.
var serialCharsets = map[string]string{
	"hex-upper":   "0123456789ABCDEF",
	"alnum-upper": "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ",
	"digits":      "0123456789",
}

const (
	minSerialLength = 6
	maxSerialLength = 24
)

func (profile DeviceProfile) Validate() error {
	if !safeIdentifier.MatchString(profile.ID) {
		return errors.New("device profile ID is invalid")
	}
	if !validOptionalCatalogName(profile.Name) {
		return errors.New("device profile name is invalid")
	}
	if !validRuntimeCatalogStatus(profile.Status) {
		return errors.New("device profile status is invalid")
	}
	return profile.Spec.Validate()
}

func (spec DeviceProfileSpec) Validate() error {
	required := []struct {
		label string
		value string
	}{
		{"brand", spec.Brand},
		{"manufacturer", spec.Manufacturer},
		{"model", spec.Model},
		{"device", spec.Device},
		{"product name", spec.ProductName},
		{"build ID", spec.BuildID},
		{"incremental", spec.Incremental},
	}
	for _, field := range required {
		if err := validatePropValue(field.label, field.value); err != nil {
			return err
		}
	}
	for _, field := range []struct {
		label string
		value string
	}{
		{"SoC manufacturer", spec.SoCManufacturer},
		{"SoC model", spec.SoCModel},
		{"board", spec.Board},
		{"platform", spec.Platform},
		{"hardware", spec.Hardware},
	} {
		if field.value == "" {
			continue
		}
		if err := validatePropValue(field.label, field.value); err != nil {
			return err
		}
	}
	if !androidReleasePattern.MatchString(spec.AndroidRelease) {
		return errors.New("android release must look like 14 or 14.0.0")
	}
	if !securityPatchPattern.MatchString(spec.SecurityPatch) {
		return errors.New("security patch must be YYYY-MM-DD")
	}
	if _, ok := serialCharsets[spec.SerialCharset]; !ok {
		return errors.New(
			"serial charset must be hex-upper, alnum-upper or digits",
		)
	}
	if spec.SerialLength < minSerialLength ||
		spec.SerialLength > maxSerialLength {
		return fmt.Errorf(
			"serial length must be between %d and %d",
			minSerialLength,
			maxSerialLength,
		)
	}
	if spec.MACPrefix != "" && !macPrefixPattern.MatchString(spec.MACPrefix) {
		return errors.New("MAC prefix must be a lowercase OUI like a4:50:46")
	}
	// The fingerprint is assembled from fields that individually passed, but
	// the separators mean a field containing '/' or ':' would silently produce
	// a differently-shaped fingerprint.
	for _, field := range []string{
		spec.Brand, spec.ProductName, spec.Device, spec.BuildID,
		spec.Incremental,
	} {
		if strings.ContainsAny(field, "/:") {
			return errors.New(
				"brand, product name, device, build ID and incremental must not contain / or :",
			)
		}
	}
	return nil
}

func validatePropValue(label, value string) error {
	if value == "" {
		return fmt.Errorf("%s is required", label)
	}
	if strings.TrimSpace(value) != value {
		return fmt.Errorf("%s must not begin or end with a space", label)
	}
	if !propValuePattern.MatchString(value) {
		return fmt.Errorf(
			"%s must be printable ASCII and at most 255 bytes; a non-breaking "+
				"space or another look-alike is refused because it fails every "+
				"comparison against the value it imitates",
			label,
		)
	}
	return nil
}

// Fingerprint builds the AOSP fingerprint:
// brand/product/device:release/id/incremental:type/tags.
func (spec DeviceProfileSpec) Fingerprint() string {
	return fmt.Sprintf(
		"%s/%s/%s:%s/%s/%s:user/release-keys",
		spec.Brand,
		spec.ProductName,
		spec.Device,
		spec.AndroidRelease,
		spec.BuildID,
		spec.Incremental,
	)
}

// Flavor is <product>-<type>, which is also what this layer has to put in
// ro.build.description - see Deviations.
func (spec DeviceProfileSpec) Flavor() string {
	return spec.ProductName + "-user"
}

// Description is the real ro.build.description: "<flavor> <release> <id>
// <incremental> <tags>". It has four spaces in it, so the boot arguments cannot
// carry it and the image layer must.
func (spec DeviceProfileSpec) Description() string {
	return fmt.Sprintf(
		"%s %s %s %s release-keys",
		spec.Flavor(),
		spec.AndroidRelease,
		spec.BuildID,
		spec.Incremental,
	)
}

// Deviations lists what the profile knowingly cannot reproduce, given whether
// the instance's image carries the identity layer. It exists so the API and the
// console can show the gap rather than imply a clean result: the same reason
// the state rail never folds "unknown" into "healthy".
func (spec DeviceProfileSpec) Deviations(identityLayer bool) []string {
	if identityLayer {
		// Measured 2026-08-31: with the layer this is the only property left,
		// and it is the only one that cannot be removed. Changing it alone took
		// screencap from 10368016 bytes to 0, because every gralloc client
		// resolves it lazily.
		return []string{
			"ro.hardware.gralloc 保持 redroid（任何阶段修改都会破坏截图，无法消除）",
		}
	}
	deviations := []string{
		// The real value has four spaces in it, so the boot arguments cannot
		// carry it. Leaving reDroid's own in place would leak
		// "redroid_x86_64-userdebug ... test-keys", so the flavor alone is the
		// least-bad stand-in on an image without the layer.
		"ro.build.description 只写入 flavor（真实值含空格，启动参数无法表达）",
		"ro.hardware / ro.boot.hardware 保持 redroid（在启动参数里覆盖会导致无法启动）",
		"ro.boot.redroid_* 保持存在（显示与解析参数的唯一输入）",
		"ro.hardware.gralloc 保持 redroid（任何阶段修改都会破坏截图）",
	}
	for _, item := range spec.properties() {
		if item.name == "ro.build.description" || bootArgumentSafe(item) {
			continue
		}
		deviations = append(
			deviations,
			item.name+" 无法生效（含空格或为功能属性，需要自建镜像层）",
		)
	}
	return deviations
}

// productPartitions is the base namespace plus every partition Android derives
// ro.product.<name> from. Setting the base alone is enough for Build.MODEL,
// but the per-partition values stay readable and would still say redroid.
var productPartitions = []string{
	"", "system.", "vendor.", "odm.", "product.", "system_ext.",
	"vendor_dlkm.",
}

// buildNamespaces mirrors the same idea for the build stamp.
var buildNamespaces = []string{
	"", "system.", "vendor.", "odm.", "product.", "system_ext.",
	"vendor_dlkm.", "bootimage.",
}

// property is one name/value pair the profile wants in force. Which layer
// carries it is decided by the value, not by whoever wrote the profile.
type property struct {
	name  string
	value string
}

// redroidBootProperties are derived by reDroid from its own boot arguments and
// cannot be suppressed there - the arguments are the only way to give the
// instance a screen and a resolver. The image layer deletes them after boot
// instead; see third_party/redroid/.
var redroidBootProperties = []string{
	"ro.boot.redroid_dpi",
	"ro.boot.redroid_fps",
	"ro.boot.redroid_gpu_mode",
	"ro.boot.redroid_gpu_node",
	"ro.boot.redroid_height",
	"ro.boot.redroid_net_dns1",
	"ro.boot.redroid_net_ndns",
	"ro.boot.redroid_net_proxy_type",
	"ro.boot.redroid_width",
}

// properties lists everything the profile puts in force, in a fixed order.
// The order matters downstream: Render's output lands in the container's Cmd,
// which the reconciler compares element by element. A map iteration here would
// make every reconcile see a changed container.
func (spec DeviceProfileSpec) properties() []property {
	fingerprint := spec.Fingerprint()
	properties := make([]property, 0, 96)
	add := func(name, value string) {
		properties = append(properties, property{name: name, value: value})
	}

	for _, partition := range productPartitions {
		prefix := "ro.product." + partition
		add(prefix+"brand", spec.Brand)
		add(prefix+"device", spec.Device)
		add(prefix+"manufacturer", spec.Manufacturer)
		add(prefix+"model", spec.Model)
		add(prefix+"name", spec.ProductName)
	}
	for _, namespace := range buildNamespaces {
		prefix := "ro." + namespace + "build."
		add(prefix+"fingerprint", fingerprint)
		add(prefix+"id", spec.BuildID)
		add(prefix+"tags", "release-keys")
		add(prefix+"type", "user")
		add(prefix+"version.incremental", spec.Incremental)
	}
	add("ro.build.description", spec.Description())
	add("ro.build.display.id", spec.BuildID)
	add("ro.build.flavor", spec.Flavor())
	add("ro.build.product", spec.ProductName)
	add("ro.build.version.security_patch", spec.SecurityPatch)
	// reDroid images ship debuggable; a production device does not.
	add("ro.debuggable", "0")

	for _, optional := range []property{
		{"ro.board.platform", spec.Platform},
		{"ro.product.board", spec.Board},
		{"ro.soc.manufacturer", spec.SoCManufacturer},
		{"ro.soc.model", spec.SoCModel},
	} {
		if optional.value != "" {
			add(optional.name, optional.value)
		}
	}
	// ro.hardware is never a boot argument: overriding it there leaves
	// surfaceflinger restarting forever. properties() lists it anyway, and
	// Render drops it, so the split stays in one place.
	if spec.Hardware != "" {
		add("ro.hardware", spec.Hardware)
		add("ro.boot.hardware", spec.Hardware)
	}
	return properties
}

// bootArgumentSafe reports whether reDroid's boot argument parser can carry the
// pair intact. It cannot carry a space, and it must never carry ro.hardware:
// overriding that in the boot arguments leaves surfaceflinger restarting
// forever, because it is where HAL module names get resolved.
func bootArgumentSafe(item property) bool {
	if strings.ContainsRune(item.value, ' ') {
		return false
	}
	return item.name != "ro.hardware" && item.name != "ro.boot.hardware"
}

// bootFallback returns the space-free stand-in Render uses for a property the
// command line cannot carry, when one exists.
//
// Only the build description has one. Its true value has four spaces, but
// leaving reDroid's own in place would leak "redroid_x86_64-userdebug ...
// test-keys", and the flavor alone is space-free and closer to the truth. The
// identity layer overwrites it with the real thing when the image has one.
func (spec DeviceProfileSpec) bootFallback(name string) (string, bool) {
	if name == "ro.build.description" {
		return spec.Flavor(), true
	}
	return "", false
}

// Render returns the boot arguments for the part of the profile the container
// command line can carry.
func (spec DeviceProfileSpec) Render() []string {
	properties := spec.properties()
	args := make([]string, 0, len(properties))
	for _, item := range properties {
		switch fallback, ok := spec.bootFallback(item.name); {
		case bootArgumentSafe(item):
			args = append(args, item.name+"="+item.value)
		case ok:
			args = append(args, item.name+"="+fallback)
		}
	}
	return args
}

// RequiresIdentityLayer reports whether this profile has anything the boot
// arguments cannot express even approximately. A profile that does not is fine
// on a stock reDroid image; one that does needs an image built by
// third_party/redroid/, and creating an instance from it on a stock image is
// refused rather than silently degraded.
func (spec DeviceProfileSpec) RequiresIdentityLayer() bool {
	for _, item := range spec.properties() {
		if bootArgumentSafe(item) {
			continue
		}
		if _, ok := spec.bootFallback(item.name); !ok {
			return true
		}
	}
	return false
}

// IdentityFile renders what the image layer applies: the values the boot
// arguments could not carry, plus the deletions only it can perform.
//
// It deliberately does not say when each line is applied. That is decided
// inside the image, because the timing was measured against reDroid and the
// Controller has no reason to know it.
func (spec DeviceProfileSpec) IdentityFile() string {
	var builder strings.Builder
	builder.WriteString(
		"# Written by Redroid Controller. Applied by\n" +
			"# /system/etc/redroid-cloud/apply-identity.sh; do not edit by hand.\n",
	)
	for _, item := range spec.properties() {
		if !bootArgumentSafe(item) {
			builder.WriteString("set " + item.name + "=" + item.value + "\n")
		}
	}
	for _, name := range redroidBootProperties {
		builder.WriteString("delete " + name + "\n")
	}
	return builder.String()
}
