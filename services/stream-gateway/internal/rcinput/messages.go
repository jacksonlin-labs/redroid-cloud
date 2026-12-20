package rcinput

import "fmt"

type Message interface {
	Type() byte
}

type ProtocolError struct {
	Code    string
	Message string
}

func (e *ProtocolError) Error() string {
	if e.Code == "" {
		return e.Message
	}
	return e.Code + ": " + e.Message
}

func protocolErrorf(code, format string, args ...any) *ProtocolError {
	return &ProtocolError{Code: code, Message: fmt.Sprintf(format, args...)}
}

const (
	TypeTouch          byte = 0x01
	TypeTouchMoveBatch byte = 0x02
	TypeKey            byte = 0x03
	TypeText           byte = 0x04
	TypeScroll         byte = 0x05
	TypeClipboardSet   byte = 0x06
	TypeAction         byte = 0x07
	TypePing           byte = 0x08
	TypeVideoMeta      byte = 0x81
	TypeClipboard      byte = 0x82
	TypeAck            byte = 0x83
	TypeError          byte = 0x84
	TypeSessionEnded   byte = 0x85
	TypePong           byte = 0x88

	CodeUnsupported  = "PROTOCOL_MESSAGE_UNSUPPORTED"
	CodeInvalid      = "INVALID_ARGUMENT"
	CodeBackpressure = "BACKPRESSURE_LIMIT"

	ActionBackOrScreenOn      = 1
	ActionExpandNotifications = 2
	ActionExpandSettings      = 3
	ActionCollapsePanels      = 4
	ActionRotate              = 5
	ActionResetVideo          = 6
	ActionStartApp            = 7
)

type TouchPoint struct {
	Slot     uint8
	X        uint16
	Y        uint16
	Pressure uint8
}

type Touch struct {
	Action   uint8
	Slot     uint8
	X        uint16
	Y        uint16
	Pressure uint8
	Epoch    uint16
}

func (m Touch) Type() byte { return TypeTouch }

type TouchMoveBatch struct {
	Epoch  uint16
	Points []TouchPoint
}

func (m TouchMoveBatch) Type() byte { return TypeTouchMoveBatch }

type Key struct {
	Seq       uint16
	Action    uint8
	Keycode   uint16
	MetaState uint32
}

func (m Key) Type() byte { return TypeKey }

type TextInput struct {
	Seq  uint16
	Text string
}

func (m TextInput) Type() byte { return TypeText }

type Scroll struct {
	X, Y  uint16
	H, V  int16
	Epoch uint16
}

func (m Scroll) Type() byte { return TypeScroll }

type ClipboardSet struct {
	Seq   uint16
	Paste bool
	Text  string
}

func (m ClipboardSet) Type() byte { return TypeClipboardSet }

type DeviceAction struct {
	Seq         uint16
	Action      uint8
	PackageName string
}

func (m DeviceAction) Type() byte { return TypeAction }

type Ping struct {
	Seq      uint16
	ClientTs uint32
}

func (m Ping) Type() byte { return TypePing }

type VideoMeta struct {
	Epoch  uint16
	Width  uint16
	Height uint16
}

func (m VideoMeta) Type() byte { return TypeVideoMeta }

type ClipboardUpdate struct {
	Text string
}

func (m ClipboardUpdate) Type() byte { return TypeClipboard }

type Ack struct {
	Seq    uint16
	Status uint8
}

func (m Ack) Type() byte { return TypeAck }

type ErrorMsg struct {
	Seq  uint16
	Code string
}

func (m ErrorMsg) Type() byte { return TypeError }

type SessionEnded struct {
	Reason string
}

func (m SessionEnded) Type() byte { return TypeSessionEnded }

type Pong struct {
	Seq      uint16
	ClientTs uint32
}

func (m Pong) Type() byte { return TypePong }
