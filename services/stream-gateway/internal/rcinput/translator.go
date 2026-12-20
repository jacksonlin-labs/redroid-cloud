package rcinput

import (
	"math"
	"time"
	"unicode/utf8"

	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/scrcpy"
)

const (
	ratePerSec    = 500.0
	rateBurst     = 200.0
	resetVideoMin = time.Second
	bpMinInterval = time.Second
	injectTextMax = 300
)

type clipboardPending struct {
	rcSeq   uint16
	restore bool
}

type Translator struct {
	epoch     uint16
	width     uint16
	height    uint16
	pressed   map[uint8]struct{}
	lastClip  string
	clipSeq   uint64
	pending   map[uint64]clipboardPending
	outbox    [][]byte
	tokens    float64
	lastFill  time.Time
	lastReset time.Time
	lastBP    time.Time
	now       func() time.Time
}

func NewTranslator() *Translator {
	return &Translator{
		pressed: make(map[uint8]struct{}),
		pending: make(map[uint64]clipboardPending),
		tokens:  rateBurst,
		now:     time.Now,
	}
}

// SetVideoSize bumps the epoch only when the size changes. scrcpy sends a new
// session packet on every RESET_VIDEO (one per PLI), and bumping on those made
// the App's touches carry a stale epoch and get dropped (LAN: epoch 36 within
// three minutes on a lossy Wi-Fi).
func (t *Translator) SetVideoSize(w, h uint16) uint16 {
	if t.epoch != 0 && w == t.width && h == t.height {
		return t.epoch
	}
	t.width = w
	t.height = h
	t.epoch++
	return t.epoch
}

func (t *Translator) TakeOutbox() [][]byte {
	out := t.outbox
	t.outbox = nil
	return out
}

func (t *Translator) Translate(m Message) (scrcpyMsgs [][]byte, reply []byte, err error) {
	if !t.takeToken() {
		return nil, t.backpressure(), nil
	}
	switch v := m.(type) {
	case Touch:
		return t.touch(v)
	case TouchMoveBatch:
		return t.moveBatch(v)
	case Key:
		return t.key(v)
	case TextInput:
		return t.text(v)
	case Scroll:
		return t.scroll(v)
	case ClipboardSet:
		return t.clipboardSet(v)
	case DeviceAction:
		return t.action(v)
	case Ping:
		return nil, Encode(Pong{Seq: v.Seq, ClientTs: v.ClientTs}), nil
	default:
		return nil, Encode(ErrorMsg{Code: CodeUnsupported}), nil
	}
}

func (t *Translator) ResetVideo() []byte {
	now := t.now()
	if !t.lastReset.IsZero() && now.Sub(t.lastReset) < resetVideoMin {
		return nil
	}
	t.lastReset = now
	return scrcpy.ResetVideo()
}

func (t *Translator) ReleaseAll() [][]byte {
	out := make([][]byte, 0, len(t.pressed))
	for slot := range t.pressed {
		out = append(out, t.touchEvent(1, slot, 0, 0, 0))
	}
	t.pressed = make(map[uint8]struct{})
	return out
}

func (t *Translator) OnDeviceMessage(b []byte) (reply []byte, err error) {
	n, msg, err := scrcpy.DecodeDeviceMessage(b)
	if err != nil {
		return nil, err
	}
	if msg == nil {
		return nil, protocolErrorf(CodeInvalid, "incomplete device message")
	}
	if n != len(b) {
		return nil, protocolErrorf(CodeInvalid, "device message length %d != %d", n, len(b))
	}
	switch msg.Type {
	case scrcpy.DeviceClipboard:
		t.lastClip = msg.Text
		return Encode(ClipboardUpdate{Text: msg.Text}), nil
	case scrcpy.DeviceAckClipboard:
		p, ok := t.pending[msg.Sequence]
		if !ok {
			return nil, nil
		}
		delete(t.pending, msg.Sequence)
		if p.restore && t.lastClip != "" {
			t.clipSeq++
			t.outbox = append(t.outbox, scrcpy.SetClipboard(t.clipSeq, false, t.lastClip))
		}
		return Encode(Ack{Seq: p.rcSeq, Status: 0}), nil
	case scrcpy.DeviceUHIDOutput:
		return nil, nil
	default:
		return nil, protocolErrorf(CodeUnsupported, "unknown device message")
	}
}

func (t *Translator) takeToken() bool {
	now := t.now()
	if t.lastFill.IsZero() {
		t.lastFill = now
		t.tokens = rateBurst
	}
	elapsed := now.Sub(t.lastFill).Seconds()
	t.tokens = math.Min(rateBurst, t.tokens+elapsed*ratePerSec)
	t.lastFill = now
	if t.tokens < 1 {
		return false
	}
	t.tokens--
	return true
}

func (t *Translator) backpressure() []byte {
	now := t.now()
	if !t.lastBP.IsZero() && now.Sub(t.lastBP) < bpMinInterval {
		return nil
	}
	t.lastBP = now
	return Encode(ErrorMsg{Code: CodeBackpressure})
}

func (t *Translator) mapCoord(n uint16) int32 {
	if t.width == 0 || t.height == 0 {
		return 0
	}
	return int32(math.Round(float64(n) * float64(t.width-1) / 65535))
}

func (t *Translator) mapCoordY(n uint16) int32 {
	if t.height == 0 {
		return 0
	}
	return int32(math.Round(float64(n) * float64(t.height-1) / 65535))
}

func (t *Translator) touchEvent(action, slot uint8, x, y uint16, pressure uint8) []byte {
	p := float64(pressure) / 255
	if action == 1 {
		p = 0
	}
	return scrcpy.InjectTouchEvent(action, uint64(slot), t.mapCoord(x), t.mapCoordY(y), t.width, t.height, p, 0, 0)
}

func (t *Translator) touch(m Touch) ([][]byte, []byte, error) {
	if m.Epoch != t.epoch {
		if m.Action == 1 || m.Action == 3 {
			delete(t.pressed, m.Slot)
			return [][]byte{t.touchEvent(1, m.Slot, m.X, m.Y, 0)}, nil, nil
		}
		return nil, nil, nil
	}
	switch m.Action {
	case 0:
		t.pressed[m.Slot] = struct{}{}
	case 1, 3:
		delete(t.pressed, m.Slot)
	}
	return [][]byte{t.touchEvent(m.Action, m.Slot, m.X, m.Y, m.Pressure)}, nil, nil
}

func (t *Translator) moveBatch(m TouchMoveBatch) ([][]byte, []byte, error) {
	if m.Epoch != t.epoch {
		return nil, nil, nil
	}
	out := make([][]byte, 0, len(m.Points))
	for _, p := range m.Points {
		out = append(out, t.touchEvent(2, p.Slot, p.X, p.Y, p.Pressure))
	}
	return out, nil, nil
}

func (t *Translator) key(m Key) ([][]byte, []byte, error) {
	switch m.Action {
	case 0, 1:
		return [][]byte{scrcpy.InjectKeycode(m.Action, uint32(m.Keycode), 0, m.MetaState)}, nil, nil
	case 2:
		return [][]byte{
			scrcpy.InjectKeycode(0, uint32(m.Keycode), 0, m.MetaState),
			scrcpy.InjectKeycode(1, uint32(m.Keycode), 0, m.MetaState),
		}, nil, nil
	default:
		return nil, Encode(ErrorMsg{Seq: m.Seq, Code: CodeInvalid}), nil
	}
}

func isPrintableASCII(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] > 0x7E {
			return false
		}
	}
	return utf8.ValidString(s)
}

func (t *Translator) text(m TextInput) ([][]byte, []byte, error) {
	if isPrintableASCII(m.Text) && len(m.Text) <= injectTextMax {
		return [][]byte{scrcpy.InjectText(m.Text)}, Encode(Ack{Seq: m.Seq, Status: 0}), nil
	}
	t.clipSeq++
	t.pending[t.clipSeq] = clipboardPending{rcSeq: m.Seq, restore: true}
	return [][]byte{scrcpy.SetClipboard(t.clipSeq, true, m.Text)}, nil, nil
}

func (t *Translator) scroll(m Scroll) ([][]byte, []byte, error) {
	if m.Epoch != t.epoch {
		return nil, nil, nil
	}
	hTiles := float64(m.H) / 256
	vTiles := float64(m.V) / 256
	return [][]byte{scrcpy.InjectScrollEvent(t.mapCoord(m.X), t.mapCoordY(m.Y), t.width, t.height, hTiles, vTiles, 0)}, nil, nil
}

func (t *Translator) clipboardSet(m ClipboardSet) ([][]byte, []byte, error) {
	t.clipSeq++
	t.pending[t.clipSeq] = clipboardPending{rcSeq: m.Seq, restore: false}
	return [][]byte{scrcpy.SetClipboard(t.clipSeq, m.Paste, m.Text)}, nil, nil
}

func (t *Translator) action(m DeviceAction) ([][]byte, []byte, error) {
	switch m.Action {
	case ActionBackOrScreenOn:
		return [][]byte{scrcpy.BackOrScreenOn(0), scrcpy.BackOrScreenOn(1)}, Encode(Ack{Seq: m.Seq, Status: 0}), nil
	case ActionExpandNotifications:
		return [][]byte{scrcpy.ExpandNotificationPanel()}, Encode(Ack{Seq: m.Seq, Status: 0}), nil
	case ActionExpandSettings:
		return [][]byte{scrcpy.ExpandSettingsPanel()}, Encode(Ack{Seq: m.Seq, Status: 0}), nil
	case ActionCollapsePanels:
		return [][]byte{scrcpy.CollapsePanels()}, Encode(Ack{Seq: m.Seq, Status: 0}), nil
	case ActionRotate:
		return [][]byte{scrcpy.RotateDevice()}, Encode(Ack{Seq: m.Seq, Status: 0}), nil
	case ActionResetVideo:
		msg := t.ResetVideo()
		if msg == nil {
			return nil, Encode(Ack{Seq: m.Seq, Status: 0}), nil
		}
		return [][]byte{msg}, Encode(Ack{Seq: m.Seq, Status: 0}), nil
	case ActionStartApp:
		return [][]byte{scrcpy.StartApp(m.PackageName)}, Encode(Ack{Seq: m.Seq, Status: 0}), nil
	default:
		return nil, Encode(ErrorMsg{Seq: m.Seq, Code: CodeInvalid}), nil
	}
}
