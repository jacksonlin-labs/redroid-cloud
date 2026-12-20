package scrcpy

import (
	"bytes"
	"encoding/binary"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// The bridge's TypeScript port (apps/redroid-bridge/src/scrcpy-protocol.ts) reads
// the same files and must produce the same bytes (SR-T16). Regenerate with
//
//	go test ./internal/scrcpy -run ControlFixtures -update
//
// and commit protocol/scrcpy-4.1/fixtures/control/.
var update = flag.Bool("update", false, "rewrite protocol/scrcpy-4.1/fixtures/control")

func controlFixtureDir() string {
	return filepath.Join("..", "..", "..", "..", "protocol", "scrcpy-4.1", "fixtures", "control")
}

// controlFixtures is every control message the bridge sends, with the
// arguments the TypeScript test passes to its encoder.
func controlFixtures() map[string][]byte {
	return map[string][]byte{
		"inject-keycode.bin":           InjectKeycode(1, 0x42, 5, 0x41),
		"inject-keycode-home-down.bin": InjectKeycode(0, 3, 0, 0),
		"inject-text.bin":              InjectText("hello, world!"),
		"inject-text-cjk.bin":          InjectText("hello 世界"),
		// 299 bytes + a 3-byte character: the partial character is dropped.
		"inject-text-truncated-partial.bin": InjectText(strings.Repeat("a", 299) + "世"),
		// 298 bytes + a complete 2-byte character + 1 byte: the cut lands
		// after "é", and truncateUTF8 still drops it (byte-for-byte quirk).
		"inject-text-truncated-complete.bin": InjectText(strings.Repeat("a", 298) + "é" + "b"),
		"inject-text-exact.bin":              InjectText(strings.Repeat("a", 297) + "世"),
		"inject-touch-down.bin":              InjectTouchEvent(0, 0, 540, 1200, 1080, 2400, 1.0, 0, 0),
		"inject-touch-move-half.bin":         InjectTouchEvent(2, 1, 100, 2399, 1080, 2400, 0.5, 0, 0),
		"inject-touch-up-zero.bin":           InjectTouchEvent(1, 9, 0, 0, 1080, 2400, 0, 0, 0),
		"inject-touch-large-pointer.bin":     InjectTouchEvent(0, 0x1234567887654321, 100, 200, 1080, 1920, 0.25, 0, 0),
		"get-clipboard-none.bin":             GetClipboard(0),
		"get-clipboard-copy.bin":             GetClipboard(CopyKeyCopy),
		"set-clipboard.bin":                  SetClipboard(0x0102030405060708, false, "复制 text"),
		"set-clipboard-paste.bin":            SetClipboard(7, true, "hello"),
		"set-clipboard-empty.bin":            SetClipboard(0, false, ""),
		"reset-video.bin":                    ResetVideo(),
	}
}

// deviceFixtures are device → bridge messages, written by hand (the gateway
// only decodes them) and decoded by both implementations.
func deviceFixtures() map[string][]byte {
	clipboard := []byte("剪贴板 text")
	frame := make([]byte, 5+len(clipboard))
	frame[0] = DeviceClipboard
	binary.BigEndian.PutUint32(frame[1:], uint32(len(clipboard)))
	copy(frame[5:], clipboard)

	ack := make([]byte, 9)
	ack[0] = DeviceAckClipboard
	binary.BigEndian.PutUint64(ack[1:], 0x0102030405060708)

	uhid := []byte{DeviceUHIDOutput, 0x00, 0x02, 0x00, 0x03, 0xaa, 0xbb, 0xcc}

	mixed := append(append(append([]byte{}, frame...), ack...), uhid...)
	return map[string][]byte{
		"device-clipboard.bin":     frame,
		"device-ack-clipboard.bin": ack,
		"device-uhid-output.bin":   uhid,
		"device-mixed.bin":         mixed,
	}
}

func TestControlFixtures(t *testing.T) {
	dir := controlFixtureDir()
	all := controlFixtures()
	for name, data := range deviceFixtures() {
		all[name] = data
	}
	if *update {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		for name, data := range all {
			if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read %s: %v (run with -update)", dir, err)
	}
	if len(entries) != len(all) {
		t.Fatalf("%d fixture files, want %d (stale files or run -update)", len(entries), len(all))
	}
	for name, want := range all {
		got, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatalf("%s: %v (run with -update)", name, err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("%s differs from the encoder (run with -update and review the diff)", name)
		}
	}
}

func TestDeviceFixturesDecode(t *testing.T) {
	data, err := os.ReadFile(filepath.Join(controlFixtureDir(), "device-mixed.bin"))
	if err != nil {
		t.Fatal(err)
	}
	var got []DeviceMessage
	for len(data) > 0 {
		n, msg, err := DecodeDeviceMessage(data)
		if err != nil {
			t.Fatal(err)
		}
		if n == 0 {
			t.Fatalf("incomplete message with %d bytes left", len(data))
		}
		got = append(got, *msg)
		data = data[n:]
	}
	want := []DeviceMessage{
		{Type: DeviceClipboard, Text: "剪贴板 text"},
		{Type: DeviceAckClipboard, Sequence: 0x0102030405060708},
		{Type: DeviceUHIDOutput, UHIDID: 2, UHIDData: []byte{0xaa, 0xbb, 0xcc}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("decoded %#v, want %#v", got, want)
	}
}
