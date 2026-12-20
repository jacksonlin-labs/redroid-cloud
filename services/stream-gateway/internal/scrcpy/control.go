package scrcpy

import (
	"encoding/binary"
	"fmt"
	"math"
)

const (
	TypeInjectKeycode            byte = 0
	TypeInjectText               byte = 1
	TypeInjectTouchEvent         byte = 2
	TypeInjectScrollEvent        byte = 3
	TypeBackOrScreenOn           byte = 4
	TypeExpandNotificationPanel  byte = 5
	TypeExpandSettingsPanel      byte = 6
	TypeCollapsePanels           byte = 7
	TypeGetClipboard             byte = 8
	TypeSetClipboard             byte = 9
	TypeSetDisplayPower          byte = 10
	TypeRotateDevice             byte = 11
	TypeUHIDCreate               byte = 12
	TypeUHIDInput                byte = 13
	TypeUHIDDestroy              byte = 14
	TypeOpenHardKeyboardSettings byte = 15
	TypeStartApp                 byte = 16
	TypeResetVideo               byte = 17
	TypeCameraSetTorch           byte = 18
	TypeCameraZoomIn             byte = 19
	TypeCameraZoomOut            byte = 20
	TypeResizeDisplay            byte = 21
	TypeScanFile                 byte = 22

	DeviceClipboard    byte = 0
	DeviceAckClipboard byte = 1
	DeviceUHIDOutput   byte = 2

	InjectTextMaxLength    = 300
	ControlMsgMaxSize      = 1 << 18
	ClipboardTextMaxLength = ControlMsgMaxSize - 14
	ScanFilePathMaxLength  = 256
	CopyKeyCopy            = 1
)

func FloatToU16fp(f float64) uint16 {
	if f <= 0 {
		return 0
	}
	if f >= 1 {
		return 0xffff
	}
	u := uint32(f * (1 << 16))
	if u >= 0xffff {
		return 0xffff
	}
	return uint16(u)
}

func FloatToI16fp(f float64) int16 {
	if f <= -1 {
		return -0x8000
	}
	if f >= 1 {
		return 0x7fff
	}
	return int16(f * (1 << 15))
}

func InjectKeycode(action byte, keycode, repeat, metastate uint32) []byte {
	buf := make([]byte, 14)
	buf[0] = TypeInjectKeycode
	buf[1] = action
	binary.BigEndian.PutUint32(buf[2:], keycode)
	binary.BigEndian.PutUint32(buf[6:], repeat)
	binary.BigEndian.PutUint32(buf[10:], metastate)
	return buf
}

func InjectText(text string) []byte {
	payload := truncateUTF8(text, InjectTextMaxLength)
	buf := make([]byte, 5+len(payload))
	buf[0] = TypeInjectText
	binary.BigEndian.PutUint32(buf[1:], uint32(len(payload)))
	copy(buf[5:], payload)
	return buf
}

func InjectTouchEvent(action byte, pointerID uint64, x, y int32, screenW, screenH uint16, pressure float64, actionButton, buttons uint32) []byte {
	buf := make([]byte, 32)
	buf[0] = TypeInjectTouchEvent
	buf[1] = action
	binary.BigEndian.PutUint64(buf[2:], pointerID)
	binary.BigEndian.PutUint32(buf[10:], uint32(x))
	binary.BigEndian.PutUint32(buf[14:], uint32(y))
	binary.BigEndian.PutUint16(buf[18:], screenW)
	binary.BigEndian.PutUint16(buf[20:], screenH)
	binary.BigEndian.PutUint16(buf[22:], FloatToU16fp(pressure))
	binary.BigEndian.PutUint32(buf[24:], actionButton)
	binary.BigEndian.PutUint32(buf[28:], buttons)
	return buf
}

func InjectScrollEvent(x, y int32, screenW, screenH uint16, hscroll, vscroll float64, buttons uint32) []byte {
	buf := make([]byte, 21)
	buf[0] = TypeInjectScrollEvent
	binary.BigEndian.PutUint32(buf[1:], uint32(x))
	binary.BigEndian.PutUint32(buf[5:], uint32(y))
	binary.BigEndian.PutUint16(buf[9:], screenW)
	binary.BigEndian.PutUint16(buf[11:], screenH)
	hn := clampFloat(hscroll/16, -1, 1)
	vn := clampFloat(vscroll/16, -1, 1)
	binary.BigEndian.PutUint16(buf[13:], uint16(FloatToI16fp(hn)))
	binary.BigEndian.PutUint16(buf[15:], uint16(FloatToI16fp(vn)))
	binary.BigEndian.PutUint32(buf[17:], buttons)
	return buf
}

func BackOrScreenOn(action byte) []byte {
	return []byte{TypeBackOrScreenOn, action}
}

func ExpandNotificationPanel() []byte { return []byte{TypeExpandNotificationPanel} }
func ExpandSettingsPanel() []byte     { return []byte{TypeExpandSettingsPanel} }
func CollapsePanels() []byte          { return []byte{TypeCollapsePanels} }
func RotateDevice() []byte            { return []byte{TypeRotateDevice} }
func OpenHardKeyboardSettings() []byte {
	return []byte{TypeOpenHardKeyboardSettings}
}
func ResetVideo() []byte    { return []byte{TypeResetVideo} }
func CameraZoomIn() []byte  { return []byte{TypeCameraZoomIn} }
func CameraZoomOut() []byte { return []byte{TypeCameraZoomOut} }

func GetClipboard(copyKey byte) []byte {
	return []byte{TypeGetClipboard, copyKey}
}

func SetClipboard(sequence uint64, paste bool, text string) []byte {
	payload := truncateUTF8(text, ClipboardTextMaxLength)
	buf := make([]byte, 14+len(payload))
	buf[0] = TypeSetClipboard
	binary.BigEndian.PutUint64(buf[1:], sequence)
	if paste {
		buf[9] = 1
	}
	binary.BigEndian.PutUint32(buf[10:], uint32(len(payload)))
	copy(buf[14:], payload)
	return buf
}

func SetDisplayPower(on bool) []byte {
	v := byte(0)
	if on {
		v = 1
	}
	return []byte{TypeSetDisplayPower, v}
}

func UHIDCreate(id, vendorID, productID uint16, name string, reportDesc []byte) []byte {
	nameBytes := truncateUTF8(name, 127)
	buf := make([]byte, 7+1+len(nameBytes)+2+len(reportDesc))
	buf[0] = TypeUHIDCreate
	binary.BigEndian.PutUint16(buf[1:], id)
	binary.BigEndian.PutUint16(buf[3:], vendorID)
	binary.BigEndian.PutUint16(buf[5:], productID)
	buf[7] = byte(len(nameBytes))
	copy(buf[8:], nameBytes)
	off := 8 + len(nameBytes)
	binary.BigEndian.PutUint16(buf[off:], uint16(len(reportDesc)))
	copy(buf[off+2:], reportDesc)
	return buf
}

func UHIDInput(id uint16, data []byte) []byte {
	buf := make([]byte, 5+len(data))
	buf[0] = TypeUHIDInput
	binary.BigEndian.PutUint16(buf[1:], id)
	binary.BigEndian.PutUint16(buf[3:], uint16(len(data)))
	copy(buf[5:], data)
	return buf
}

func UHIDDestroy(id uint16) []byte {
	buf := make([]byte, 3)
	buf[0] = TypeUHIDDestroy
	binary.BigEndian.PutUint16(buf[1:], id)
	return buf
}

func StartApp(name string) []byte {
	payload := truncateUTF8(name, 255)
	buf := make([]byte, 2+len(payload))
	buf[0] = TypeStartApp
	buf[1] = byte(len(payload))
	copy(buf[2:], payload)
	return buf
}

func CameraSetTorch(on bool) []byte {
	v := byte(0)
	if on {
		v = 1
	}
	return []byte{TypeCameraSetTorch, v}
}

func ResizeDisplay(width, height uint16) []byte {
	buf := make([]byte, 5)
	buf[0] = TypeResizeDisplay
	binary.BigEndian.PutUint16(buf[1:], width)
	binary.BigEndian.PutUint16(buf[3:], height)
	return buf
}

func ScanFile(path string) []byte {
	payload := truncateUTF8(path, ScanFilePathMaxLength)
	buf := make([]byte, 5+len(payload))
	buf[0] = TypeScanFile
	binary.BigEndian.PutUint32(buf[1:], uint32(len(payload)))
	copy(buf[5:], payload)
	return buf
}

type DeviceMessage struct {
	Type     byte
	Text     string
	Sequence uint64
	UHIDID   uint16
	UHIDData []byte
}

func DecodeDeviceMessage(buf []byte) (int, *DeviceMessage, error) {
	if len(buf) == 0 {
		return 0, nil, nil
	}
	switch buf[0] {
	case DeviceClipboard:
		if len(buf) < 5 {
			return 0, nil, nil
		}
		n := int(binary.BigEndian.Uint32(buf[1:5]))
		if len(buf) < 5+n {
			return 0, nil, nil
		}
		return 5 + n, &DeviceMessage{Type: DeviceClipboard, Text: string(buf[5 : 5+n])}, nil
	case DeviceAckClipboard:
		if len(buf) < 9 {
			return 0, nil, nil
		}
		return 9, &DeviceMessage{Type: DeviceAckClipboard, Sequence: binary.BigEndian.Uint64(buf[1:9])}, nil
	case DeviceUHIDOutput:
		if len(buf) < 5 {
			return 0, nil, nil
		}
		id := binary.BigEndian.Uint16(buf[1:3])
		n := int(binary.BigEndian.Uint16(buf[3:5]))
		if len(buf) < 5+n {
			return 0, nil, nil
		}
		data := append([]byte(nil), buf[5:5+n]...)
		return 5 + n, &DeviceMessage{Type: DeviceUHIDOutput, UHIDID: id, UHIDData: data}, nil
	default:
		return 0, nil, fmt.Errorf("unknown device message type %d", buf[0])
	}
}

func clampFloat(v, lo, hi float64) float64 {
	return math.Min(hi, math.Max(lo, v))
}

func truncateUTF8(s string, max int) []byte {
	b := []byte(s)
	if len(b) <= max {
		return b
	}
	b = b[:max]
	for len(b) > 0 && !utf8Start(b[len(b)-1]) && (b[len(b)-1]&0xC0) == 0x80 {
		b = b[:len(b)-1]
	}
	if len(b) > 0 && (b[len(b)-1]&0xC0) == 0xC0 {
		b = b[:len(b)-1]
	}
	return b
}

func utf8Start(c byte) bool {
	return c&0xC0 != 0x80
}
