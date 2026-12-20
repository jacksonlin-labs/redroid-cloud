package rcinput

import (
	"encoding/binary"
	"regexp"
	"unicode/utf8"
)

var startAppPackage = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$`)

var sessionEndedReasons = map[string]struct{}{
	"CONTROL_SESSION_RELEASED": {},
	"CONTROL_SESSION_REVOKED":  {},
	"STREAM_CLOSED_BY_CLIENT":  {},
	"DEVICE_UNAVAILABLE":       {},
	"SCRCPY_EXITED":            {},
	"BACKPRESSURE_LIMIT":       {},
	"GATEWAY_SHUTDOWN":         {},
}

func Decode(b []byte) (Message, error) {
	if len(b) == 0 {
		return nil, protocolErrorf(CodeInvalid, "empty message")
	}
	switch b[0] {
	case TypeTouch:
		return decodeTouch(b)
	case TypeTouchMoveBatch:
		return decodeTouchMoveBatch(b)
	case TypeKey:
		return decodeKey(b)
	case TypeText:
		return decodeText(b)
	case TypeScroll:
		return decodeScroll(b)
	case TypeClipboardSet:
		return decodeClipboardSet(b)
	case TypeAction:
		return decodeAction(b)
	case TypePing:
		return decodePing(b)
	case TypeVideoMeta:
		return decodeVideoMeta(b)
	case TypeClipboard:
		return decodeClipboard(b)
	case TypeAck:
		return decodeAck(b)
	case TypeError:
		return decodeError(b)
	case TypeSessionEnded:
		return decodeSessionEnded(b)
	case TypePong:
		return decodePong(b)
	default:
		return nil, protocolErrorf(CodeUnsupported, "unsupported type %d", b[0])
	}
}

func Encode(m Message) []byte {
	switch v := m.(type) {
	case Touch:
		return encodeTouch(v)
	case TouchMoveBatch:
		return encodeTouchMoveBatch(v)
	case Key:
		return encodeKey(v)
	case TextInput:
		return encodeText(v)
	case Scroll:
		return encodeScroll(v)
	case ClipboardSet:
		return encodeClipboardSet(v)
	case DeviceAction:
		return encodeAction(v)
	case Ping:
		return encodePing(v)
	case VideoMeta:
		return encodeVideoMeta(v)
	case ClipboardUpdate:
		return encodeClipboard(v)
	case Ack:
		return encodeAck(v)
	case ErrorMsg:
		return encodeError(v)
	case SessionEnded:
		return encodeSessionEnded(v)
	case Pong:
		return encodePong(v)
	default:
		return nil
	}
}

func requireExact(b []byte, n int, name string) error {
	if len(b) != n {
		return protocolErrorf(CodeInvalid, "%s length %d != %d", name, len(b), n)
	}
	return nil
}

func requireMin(b []byte, n int, name string) error {
	if len(b) < n {
		return protocolErrorf(CodeInvalid, "%s truncated", name)
	}
	return nil
}

func decodeTouch(b []byte) (Message, error) {
	if err := requireExact(b, 10, "TOUCH"); err != nil {
		return nil, err
	}
	action := b[1]
	if action > 3 {
		return nil, protocolErrorf(CodeInvalid, "TOUCH action unsupported")
	}
	slot := b[2]
	if slot > 9 {
		return nil, protocolErrorf(CodeInvalid, "slot out of range")
	}
	return Touch{
		Action:   action,
		Slot:     slot,
		X:        binary.BigEndian.Uint16(b[3:5]),
		Y:        binary.BigEndian.Uint16(b[5:7]),
		Pressure: b[7],
		Epoch:    binary.BigEndian.Uint16(b[8:10]),
	}, nil
}

func encodeTouch(m Touch) []byte {
	b := make([]byte, 10)
	b[0] = TypeTouch
	b[1] = m.Action
	b[2] = m.Slot
	binary.BigEndian.PutUint16(b[3:], m.X)
	binary.BigEndian.PutUint16(b[5:], m.Y)
	b[7] = m.Pressure
	binary.BigEndian.PutUint16(b[8:], m.Epoch)
	return b
}

func decodeTouchMoveBatch(b []byte) (Message, error) {
	if err := requireMin(b, 4, "TOUCH_MOVE_BATCH"); err != nil {
		return nil, err
	}
	n := int(b[3])
	if n < 1 || n > 10 {
		return nil, protocolErrorf(CodeInvalid, "TOUCH_MOVE_BATCH n out of range")
	}
	if err := requireExact(b, 4+6*n, "TOUCH_MOVE_BATCH"); err != nil {
		return nil, err
	}
	points := make([]TouchPoint, n)
	off := 4
	for i := 0; i < n; i++ {
		slot := b[off]
		if slot > 9 {
			return nil, protocolErrorf(CodeInvalid, "slot out of range")
		}
		points[i] = TouchPoint{
			Slot:     slot,
			X:        binary.BigEndian.Uint16(b[off+1 : off+3]),
			Y:        binary.BigEndian.Uint16(b[off+3 : off+5]),
			Pressure: b[off+5],
		}
		off += 6
	}
	return TouchMoveBatch{Epoch: binary.BigEndian.Uint16(b[1:3]), Points: points}, nil
}

func encodeTouchMoveBatch(m TouchMoveBatch) []byte {
	b := make([]byte, 4+6*len(m.Points))
	b[0] = TypeTouchMoveBatch
	binary.BigEndian.PutUint16(b[1:], m.Epoch)
	b[3] = byte(len(m.Points))
	off := 4
	for _, p := range m.Points {
		b[off] = p.Slot
		binary.BigEndian.PutUint16(b[off+1:], p.X)
		binary.BigEndian.PutUint16(b[off+3:], p.Y)
		b[off+5] = p.Pressure
		off += 6
	}
	return b
}

func decodeKey(b []byte) (Message, error) {
	if err := requireExact(b, 10, "KEY"); err != nil {
		return nil, err
	}
	if b[3] > 2 {
		return nil, protocolErrorf(CodeInvalid, "KEY action unsupported")
	}
	return Key{
		Seq:       binary.BigEndian.Uint16(b[1:3]),
		Action:    b[3],
		Keycode:   binary.BigEndian.Uint16(b[4:6]),
		MetaState: binary.BigEndian.Uint32(b[6:10]),
	}, nil
}

func encodeKey(m Key) []byte {
	b := make([]byte, 10)
	b[0] = TypeKey
	binary.BigEndian.PutUint16(b[1:], m.Seq)
	b[3] = m.Action
	binary.BigEndian.PutUint16(b[4:], m.Keycode)
	binary.BigEndian.PutUint32(b[6:], m.MetaState)
	return b
}

func decodeText(b []byte) (Message, error) {
	if err := requireMin(b, 5, "TEXT"); err != nil {
		return nil, err
	}
	n := int(binary.BigEndian.Uint16(b[3:5]))
	if n < 1 || n > 4096 {
		return nil, protocolErrorf(CodeInvalid, "TEXT length out of range")
	}
	if err := requireExact(b, 5+n, "TEXT"); err != nil {
		return nil, err
	}
	if !utf8.Valid(b[5:]) {
		return nil, protocolErrorf(CodeInvalid, "TEXT invalid utf8")
	}
	return TextInput{Seq: binary.BigEndian.Uint16(b[1:3]), Text: string(b[5:])}, nil
}

func encodeText(m TextInput) []byte {
	payload := []byte(m.Text)
	b := make([]byte, 5+len(payload))
	b[0] = TypeText
	binary.BigEndian.PutUint16(b[1:], m.Seq)
	binary.BigEndian.PutUint16(b[3:], uint16(len(payload)))
	copy(b[5:], payload)
	return b
}

func decodeScroll(b []byte) (Message, error) {
	if err := requireExact(b, 11, "SCROLL"); err != nil {
		return nil, err
	}
	h := int16(binary.BigEndian.Uint16(b[5:7]))
	v := int16(binary.BigEndian.Uint16(b[7:9]))
	if h < -4096 || h > 4096 || v < -4096 || v > 4096 {
		return nil, protocolErrorf(CodeInvalid, "SCROLL delta out of range")
	}
	return Scroll{
		X:     binary.BigEndian.Uint16(b[1:3]),
		Y:     binary.BigEndian.Uint16(b[3:5]),
		H:     h,
		V:     v,
		Epoch: binary.BigEndian.Uint16(b[9:11]),
	}, nil
}

func encodeScroll(m Scroll) []byte {
	b := make([]byte, 11)
	b[0] = TypeScroll
	binary.BigEndian.PutUint16(b[1:], m.X)
	binary.BigEndian.PutUint16(b[3:], m.Y)
	binary.BigEndian.PutUint16(b[5:], uint16(m.H))
	binary.BigEndian.PutUint16(b[7:], uint16(m.V))
	binary.BigEndian.PutUint16(b[9:], m.Epoch)
	return b
}

func decodeClipboardSet(b []byte) (Message, error) {
	if err := requireMin(b, 8, "CLIPBOARD_SET"); err != nil {
		return nil, err
	}
	if b[3] > 1 {
		return nil, protocolErrorf(CodeInvalid, "CLIPBOARD_SET paste invalid")
	}
	n := int(binary.BigEndian.Uint32(b[4:8]))
	if n > 262000 {
		return nil, protocolErrorf(CodeInvalid, "CLIPBOARD_SET length out of range")
	}
	if err := requireExact(b, 8+n, "CLIPBOARD_SET"); err != nil {
		return nil, err
	}
	if !utf8.Valid(b[8:]) {
		return nil, protocolErrorf(CodeInvalid, "CLIPBOARD_SET invalid utf8")
	}
	return ClipboardSet{
		Seq:   binary.BigEndian.Uint16(b[1:3]),
		Paste: b[3] == 1,
		Text:  string(b[8:]),
	}, nil
}

func encodeClipboardSet(m ClipboardSet) []byte {
	payload := []byte(m.Text)
	b := make([]byte, 8+len(payload))
	b[0] = TypeClipboardSet
	binary.BigEndian.PutUint16(b[1:], m.Seq)
	if m.Paste {
		b[3] = 1
	}
	binary.BigEndian.PutUint32(b[4:], uint32(len(payload)))
	copy(b[8:], payload)
	return b
}

func decodeAction(b []byte) (Message, error) {
	if err := requireMin(b, 4, "ACTION"); err != nil {
		return nil, err
	}
	action := b[3]
	if action < 1 || action > 7 {
		return nil, protocolErrorf(CodeInvalid, "ACTION unsupported")
	}
	if action != ActionStartApp {
		if err := requireExact(b, 4, "ACTION"); err != nil {
			return nil, err
		}
		return DeviceAction{Seq: binary.BigEndian.Uint16(b[1:3]), Action: action}, nil
	}
	if err := requireMin(b, 5, "ACTION"); err != nil {
		return nil, err
	}
	n := int(b[4])
	if err := requireExact(b, 5+n, "ACTION"); err != nil {
		return nil, err
	}
	pkg := string(b[5:])
	if !startAppPackage.MatchString(pkg) {
		return nil, protocolErrorf(CodeInvalid, "START_APP package invalid")
	}
	return DeviceAction{Seq: binary.BigEndian.Uint16(b[1:3]), Action: action, PackageName: pkg}, nil
}

func encodeAction(m DeviceAction) []byte {
	if m.Action != ActionStartApp {
		b := make([]byte, 4)
		b[0] = TypeAction
		binary.BigEndian.PutUint16(b[1:], m.Seq)
		b[3] = m.Action
		return b
	}
	pkg := []byte(m.PackageName)
	b := make([]byte, 5+len(pkg))
	b[0] = TypeAction
	binary.BigEndian.PutUint16(b[1:], m.Seq)
	b[3] = m.Action
	b[4] = byte(len(pkg))
	copy(b[5:], pkg)
	return b
}

func decodePing(b []byte) (Message, error) {
	if err := requireExact(b, 7, "PING"); err != nil {
		return nil, err
	}
	return Ping{Seq: binary.BigEndian.Uint16(b[1:3]), ClientTs: binary.BigEndian.Uint32(b[3:7])}, nil
}

func encodePing(m Ping) []byte {
	b := make([]byte, 7)
	b[0] = TypePing
	binary.BigEndian.PutUint16(b[1:], m.Seq)
	binary.BigEndian.PutUint32(b[3:], m.ClientTs)
	return b
}

func decodeVideoMeta(b []byte) (Message, error) {
	if err := requireExact(b, 7, "VIDEO_META"); err != nil {
		return nil, err
	}
	return VideoMeta{
		Epoch:  binary.BigEndian.Uint16(b[1:3]),
		Width:  binary.BigEndian.Uint16(b[3:5]),
		Height: binary.BigEndian.Uint16(b[5:7]),
	}, nil
}

func encodeVideoMeta(m VideoMeta) []byte {
	b := make([]byte, 7)
	b[0] = TypeVideoMeta
	binary.BigEndian.PutUint16(b[1:], m.Epoch)
	binary.BigEndian.PutUint16(b[3:], m.Width)
	binary.BigEndian.PutUint16(b[5:], m.Height)
	return b
}

func decodeClipboard(b []byte) (Message, error) {
	if err := requireMin(b, 5, "CLIPBOARD"); err != nil {
		return nil, err
	}
	n := int(binary.BigEndian.Uint32(b[1:5]))
	if n > 262000 {
		return nil, protocolErrorf(CodeInvalid, "CLIPBOARD length out of range")
	}
	if err := requireExact(b, 5+n, "CLIPBOARD"); err != nil {
		return nil, err
	}
	if !utf8.Valid(b[5:]) {
		return nil, protocolErrorf(CodeInvalid, "CLIPBOARD invalid utf8")
	}
	return ClipboardUpdate{Text: string(b[5:])}, nil
}

func encodeClipboard(m ClipboardUpdate) []byte {
	payload := []byte(m.Text)
	b := make([]byte, 5+len(payload))
	b[0] = TypeClipboard
	binary.BigEndian.PutUint32(b[1:], uint32(len(payload)))
	copy(b[5:], payload)
	return b
}

func decodeAck(b []byte) (Message, error) {
	if err := requireExact(b, 4, "ACK"); err != nil {
		return nil, err
	}
	return Ack{Seq: binary.BigEndian.Uint16(b[1:3]), Status: b[3]}, nil
}

func encodeAck(m Ack) []byte {
	b := make([]byte, 4)
	b[0] = TypeAck
	binary.BigEndian.PutUint16(b[1:], m.Seq)
	b[3] = m.Status
	return b
}

func decodeError(b []byte) (Message, error) {
	if err := requireMin(b, 4, "ERROR"); err != nil {
		return nil, err
	}
	n := int(b[3])
	if n < 1 {
		return nil, protocolErrorf(CodeInvalid, "ERROR code empty")
	}
	if err := requireExact(b, 4+n, "ERROR"); err != nil {
		return nil, err
	}
	return ErrorMsg{Seq: binary.BigEndian.Uint16(b[1:3]), Code: string(b[4:])}, nil
}

func encodeError(m ErrorMsg) []byte {
	code := []byte(m.Code)
	b := make([]byte, 4+len(code))
	b[0] = TypeError
	binary.BigEndian.PutUint16(b[1:], m.Seq)
	b[3] = byte(len(code))
	copy(b[4:], code)
	return b
}

func decodeSessionEnded(b []byte) (Message, error) {
	if err := requireMin(b, 2, "SESSION_ENDED"); err != nil {
		return nil, err
	}
	n := int(b[1])
	if err := requireExact(b, 2+n, "SESSION_ENDED"); err != nil {
		return nil, err
	}
	reason := string(b[2:])
	if _, ok := sessionEndedReasons[reason]; !ok {
		return nil, protocolErrorf(CodeInvalid, "SESSION_ENDED reason invalid")
	}
	return SessionEnded{Reason: reason}, nil
}

func encodeSessionEnded(m SessionEnded) []byte {
	reason := []byte(m.Reason)
	b := make([]byte, 2+len(reason))
	b[0] = TypeSessionEnded
	b[1] = byte(len(reason))
	copy(b[2:], reason)
	return b
}

func decodePong(b []byte) (Message, error) {
	if err := requireExact(b, 7, "PONG"); err != nil {
		return nil, err
	}
	return Pong{Seq: binary.BigEndian.Uint16(b[1:3]), ClientTs: binary.BigEndian.Uint32(b[3:7])}, nil
}

func encodePong(m Pong) []byte {
	b := make([]byte, 7)
	b[0] = TypePong
	binary.BigEndian.PutUint16(b[1:], m.Seq)
	binary.BigEndian.PutUint32(b[3:], m.ClientTs)
	return b
}
