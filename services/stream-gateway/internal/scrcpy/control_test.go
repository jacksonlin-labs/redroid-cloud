package scrcpy

import (
	"bytes"
	"encoding/binary"
	"testing"
)

func TestSerializeInjectKeycode(t *testing.T) {
	got := InjectKeycode(0x01, 0x42, 5, 0x41)
	want := []byte{
		TypeInjectKeycode,
		0x01,
		0x00, 0x00, 0x00, 0x42,
		0x00, 0x00, 0x00, 0x05,
		0x00, 0x00, 0x00, 0x41,
	}
	assertBytes(t, got, want)
}

func TestSerializeInjectText(t *testing.T) {
	got := InjectText("hello, world!")
	want := []byte{
		TypeInjectText,
		0x00, 0x00, 0x00, 0x0d,
		'h', 'e', 'l', 'l', 'o', ',', ' ', 'w', 'o', 'r', 'l', 'd', '!',
	}
	assertBytes(t, got, want)
}

func TestSerializeInjectTextLong(t *testing.T) {
	text := bytes.Repeat([]byte{'a'}, InjectTextMaxLength)
	got := InjectText(string(text))
	if len(got) != 5+InjectTextMaxLength {
		t.Fatalf("len=%d", len(got))
	}
	if got[0] != TypeInjectText {
		t.Fatalf("type %d", got[0])
	}
	if binary.BigEndian.Uint32(got[1:5]) != InjectTextMaxLength {
		t.Fatalf("len field %d", binary.BigEndian.Uint32(got[1:5]))
	}
	if !bytes.Equal(got[5:], text) {
		t.Fatal("payload")
	}
}

func TestSerializeInjectTouchEvent(t *testing.T) {
	got := InjectTouchEvent(0x00, 0x1234567887654321, 100, 200, 1080, 1920, 1.0, 1, 1)
	want := []byte{
		TypeInjectTouchEvent,
		0x00,
		0x12, 0x34, 0x56, 0x78, 0x87, 0x65, 0x43, 0x21,
		0x00, 0x00, 0x00, 0x64, 0x00, 0x00, 0x00, 0xc8,
		0x04, 0x38, 0x07, 0x80,
		0xff, 0xff,
		0x00, 0x00, 0x00, 0x01,
		0x00, 0x00, 0x00, 0x01,
	}
	assertBytes(t, got, want)
}

func TestSerializeInjectScrollEvent(t *testing.T) {
	got := InjectScrollEvent(260, 1026, 1080, 1920, 16, -16, 1)
	want := []byte{
		TypeInjectScrollEvent,
		0x00, 0x00, 0x01, 0x04, 0x00, 0x00, 0x04, 0x02,
		0x04, 0x38, 0x07, 0x80,
		0x7F, 0xFF,
		0x80, 0x00,
		0x00, 0x00, 0x00, 0x01,
	}
	assertBytes(t, got, want)
}

func TestSerializeBackOrScreenOn(t *testing.T) {
	assertBytes(t, BackOrScreenOn(0x01), []byte{TypeBackOrScreenOn, 0x01})
}

func TestSerializeExpandNotificationPanel(t *testing.T) {
	assertBytes(t, ExpandNotificationPanel(), []byte{TypeExpandNotificationPanel})
}

func TestSerializeExpandSettingsPanel(t *testing.T) {
	assertBytes(t, ExpandSettingsPanel(), []byte{TypeExpandSettingsPanel})
}

func TestSerializeCollapsePanels(t *testing.T) {
	assertBytes(t, CollapsePanels(), []byte{TypeCollapsePanels})
}

func TestSerializeGetClipboard(t *testing.T) {
	assertBytes(t, GetClipboard(CopyKeyCopy), []byte{TypeGetClipboard, CopyKeyCopy})
}

func TestSerializeSetClipboard(t *testing.T) {
	got := SetClipboard(0x0102030405060708, true, "hello, world!")
	want := []byte{
		TypeSetClipboard,
		0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
		1,
		0x00, 0x00, 0x00, 0x0d,
		'h', 'e', 'l', 'l', 'o', ',', ' ', 'w', 'o', 'r', 'l', 'd', '!',
	}
	assertBytes(t, got, want)
}

func TestSerializeSetClipboardLong(t *testing.T) {
	text := bytes.Repeat([]byte{'a'}, ClipboardTextMaxLength)
	got := SetClipboard(0x0102030405060708, true, string(text))
	if len(got) != ControlMsgMaxSize {
		t.Fatalf("len=%d want %d", len(got), ControlMsgMaxSize)
	}
	if got[0] != TypeSetClipboard {
		t.Fatalf("type")
	}
	if binary.BigEndian.Uint64(got[1:9]) != 0x0102030405060708 {
		t.Fatalf("seq")
	}
	if got[9] != 1 {
		t.Fatalf("paste")
	}
	if binary.BigEndian.Uint32(got[10:14]) != uint32(ClipboardTextMaxLength) {
		t.Fatalf("len field")
	}
	if !bytes.Equal(got[14:], text) {
		t.Fatal("payload")
	}
}

func TestSerializeSetDisplayPower(t *testing.T) {
	assertBytes(t, SetDisplayPower(true), []byte{TypeSetDisplayPower, 0x01})
}

func TestSerializeRotateDevice(t *testing.T) {
	assertBytes(t, RotateDevice(), []byte{TypeRotateDevice})
}

func TestSerializeUHIDCreate(t *testing.T) {
	got := UHIDCreate(42, 0x1234, 0x5678, "ABC", []byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11})
	want := []byte{
		TypeUHIDCreate,
		0, 42,
		0x12, 0x34,
		0x56, 0x78,
		3,
		65, 66, 67,
		0, 11,
		1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
	}
	assertBytes(t, got, want)
}

func TestSerializeUHIDInput(t *testing.T) {
	got := UHIDInput(42, []byte{1, 2, 3, 4, 5})
	want := []byte{TypeUHIDInput, 0, 42, 0, 5, 1, 2, 3, 4, 5}
	assertBytes(t, got, want)
}

func TestSerializeUHIDDestroy(t *testing.T) {
	assertBytes(t, UHIDDestroy(42), []byte{TypeUHIDDestroy, 0, 42})
}

func TestSerializeOpenHardKeyboard(t *testing.T) {
	assertBytes(t, OpenHardKeyboardSettings(), []byte{TypeOpenHardKeyboardSettings})
}

func TestSerializeStartApp(t *testing.T) {
	got := StartApp("firefox")
	want := []byte{TypeStartApp, 7, 'f', 'i', 'r', 'e', 'f', 'o', 'x'}
	assertBytes(t, got, want)
}

func TestSerializeResetVideo(t *testing.T) {
	assertBytes(t, ResetVideo(), []byte{TypeResetVideo})
}

func TestSerializeCameraSetTorch(t *testing.T) {
	assertBytes(t, CameraSetTorch(true), []byte{TypeCameraSetTorch, 0x01})
}

func TestSerializeCameraZoomIn(t *testing.T) {
	assertBytes(t, CameraZoomIn(), []byte{TypeCameraZoomIn})
}

func TestSerializeCameraZoomOut(t *testing.T) {
	assertBytes(t, CameraZoomOut(), []byte{TypeCameraZoomOut})
}

func TestSerializeResizeDisplay(t *testing.T) {
	got := ResizeDisplay(1920, 1080)
	want := []byte{TypeResizeDisplay, byte(1920 >> 8), byte(1920 & 0xff), byte(1080 >> 8), byte(1080 & 0xff)}
	assertBytes(t, got, want)
}

func TestSerializeScanFile(t *testing.T) {
	got := ScanFile("/sdcard/Download")
	want := []byte{
		TypeScanFile,
		0x00, 0x00, 0x00, 0x10,
		'/', 's', 'd', 'c', 'a', 'r', 'd',
		'/', 'D', 'o', 'w', 'n', 'l', 'o', 'a', 'd',
	}
	assertBytes(t, got, want)
}

func TestDecodeDeviceMessage(t *testing.T) {
	clip := append([]byte{DeviceClipboard, 0, 0, 0, 5}, []byte("hello")...)
	n, msg, err := DecodeDeviceMessage(clip)
	if err != nil || n != len(clip) || msg.Text != "hello" {
		t.Fatalf("clipboard n=%d err=%v msg=%+v", n, err, msg)
	}
	ack := make([]byte, 9)
	ack[0] = DeviceAckClipboard
	binary.BigEndian.PutUint64(ack[1:], 99)
	n, msg, err = DecodeDeviceMessage(ack)
	if err != nil || n != 9 || msg.Sequence != 99 {
		t.Fatalf("ack n=%d err=%v seq=%d", n, err, msg.Sequence)
	}
	uhid := []byte{DeviceUHIDOutput, 0, 1, 0, 2, 9, 8}
	n, msg, err = DecodeDeviceMessage(uhid)
	if err != nil || n != 7 || msg.UHIDID != 1 || !bytes.Equal(msg.UHIDData, []byte{9, 8}) {
		t.Fatalf("uhid %+v err=%v", msg, err)
	}
	if n, msg, err := DecodeDeviceMessage([]byte{9}); err == nil || n != 0 || msg != nil {
		t.Fatalf("unknown type")
	}
	if n, _, err := DecodeDeviceMessage(clip[:3]); err != nil || n != 0 {
		t.Fatalf("incomplete")
	}
}

func assertBytes(t *testing.T, got, want []byte) {
	t.Helper()
	if !bytes.Equal(got, want) {
		t.Fatalf("\ngot  %x\nwant %x", got, want)
	}
}
