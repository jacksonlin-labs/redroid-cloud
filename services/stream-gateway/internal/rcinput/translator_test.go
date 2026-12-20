package rcinput

import (
	"bytes"
	"encoding/binary"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/scrcpy"
)

func TestCoordMap(t *testing.T) {
	tr := NewTranslator()
	epoch := tr.SetVideoSize(720, 1280)
	if epoch != 1 {
		t.Fatalf("epoch %d", epoch)
	}
	msgs, _, err := tr.Translate(Touch{Action: 0, Slot: 0, X: 0, Y: 0, Pressure: 255, Epoch: epoch})
	if err != nil || len(msgs) != 1 {
		t.Fatalf("down err=%v n=%d", err, len(msgs))
	}
	if x := int32(binary.BigEndian.Uint32(msgs[0][10:14])); x != 0 {
		t.Fatalf("x0=%d", x)
	}
	if y := int32(binary.BigEndian.Uint32(msgs[0][14:18])); y != 0 {
		t.Fatalf("y0=%d", y)
	}
	msgs, _, err = tr.Translate(Touch{Action: 1, Slot: 0, X: 65535, Y: 65535, Pressure: 0, Epoch: epoch})
	if err != nil || len(msgs) != 1 {
		t.Fatalf("up err=%v", err)
	}
	if x := int32(binary.BigEndian.Uint32(msgs[0][10:14])); x != 719 {
		t.Fatalf("x max=%d want 719", x)
	}
	if y := int32(binary.BigEndian.Uint32(msgs[0][14:18])); y != 1279 {
		t.Fatalf("y max=%d want 1279", y)
	}
}

func TestOldEpochDropsDownKeepsUp(t *testing.T) {
	tr := NewTranslator()
	old := tr.SetVideoSize(720, 1280)
	tr.Translate(Touch{Action: 0, Slot: 2, X: 10, Y: 10, Pressure: 255, Epoch: old})
	newEpoch := tr.SetVideoSize(1280, 720)
	down, _, err := tr.Translate(Touch{Action: 0, Slot: 1, X: 1, Y: 1, Pressure: 255, Epoch: old})
	if err != nil || len(down) != 0 {
		t.Fatalf("old down forwarded: %v %d", err, len(down))
	}
	move, _, err := tr.Translate(TouchMoveBatch{Epoch: old, Points: []TouchPoint{{Slot: 2, X: 2, Y: 2, Pressure: 1}}})
	if err != nil || len(move) != 0 {
		t.Fatalf("old move forwarded")
	}
	up, _, err := tr.Translate(Touch{Action: 1, Slot: 2, X: 3, Y: 3, Pressure: 1, Epoch: old})
	if err != nil || len(up) != 1 {
		t.Fatalf("old up missing")
	}
	if up[0][1] != 1 {
		t.Fatalf("expected UP action")
	}
	// The replayed UP uses the current (rotated) size, not the old one.
	if w := binary.BigEndian.Uint16(up[0][18:20]); w != 1280 {
		t.Fatalf("up used stale size %d", w)
	}
	if newEpoch == old {
		t.Fatalf("epoch did not advance")
	}
}

func TestReleaseAll(t *testing.T) {
	tr := NewTranslator()
	e := tr.SetVideoSize(100, 200)
	tr.Translate(Touch{Action: 0, Slot: 0, X: 1, Y: 1, Pressure: 10, Epoch: e})
	tr.Translate(Touch{Action: 0, Slot: 3, X: 2, Y: 2, Pressure: 10, Epoch: e})
	got := tr.ReleaseAll()
	if len(got) != 2 {
		t.Fatalf("n=%d", len(got))
	}
	for _, m := range got {
		if m[1] != 1 {
			t.Fatalf("not up: %x", m)
		}
		if binary.BigEndian.Uint16(m[22:24]) != 0 {
			t.Fatalf("pressure not 0")
		}
	}
	if extra := tr.ReleaseAll(); len(extra) != 0 {
		t.Fatalf("second release %d", len(extra))
	}
}

func TestTextASCIIVsChinese(t *testing.T) {
	tr := NewTranslator()
	tr.SetVideoSize(720, 1280)
	ascii, reply, err := tr.Translate(TextInput{Seq: 4, Text: "hello"})
	if err != nil || len(ascii) != 1 || ascii[0][0] != scrcpy.TypeInjectText {
		t.Fatalf("ascii path %v %x", err, ascii)
	}
	if reply[0] != TypeAck {
		t.Fatalf("ascii ack")
	}
	zh, reply, err := tr.Translate(TextInput{Seq: 5, Text: "你好"})
	if err != nil || len(zh) != 1 || zh[0][0] != scrcpy.TypeSetClipboard {
		t.Fatalf("zh path %v", err)
	}
	if reply != nil {
		t.Fatalf("zh should wait for device ack")
	}
	seq := binary.BigEndian.Uint64(zh[0][1:9])
	ack := make([]byte, 9)
	ack[0] = scrcpy.DeviceAckClipboard
	binary.BigEndian.PutUint64(ack[1:], seq)
	tr.lastClip = "prev"
	appReply, err := tr.OnDeviceMessage(ack)
	if err != nil || appReply[0] != TypeAck {
		t.Fatalf("ack map %v %x", err, appReply)
	}
	if binary.BigEndian.Uint16(appReply[1:3]) != 5 {
		t.Fatalf("seq map %x", appReply)
	}
	out := tr.TakeOutbox()
	if len(out) != 1 || out[0][0] != scrcpy.TypeSetClipboard || out[0][9] != 0 {
		t.Fatalf("restore clipboard %x", out)
	}
}

func TestClipboardDeviceToApp(t *testing.T) {
	tr := NewTranslator()
	payload := append([]byte{scrcpy.DeviceClipboard, 0, 0, 0, 3}, []byte("abc")...)
	reply, err := tr.OnDeviceMessage(payload)
	if err != nil || reply[0] != TypeClipboard {
		t.Fatalf("%v %x", err, reply)
	}
	if tr.lastClip != "abc" {
		t.Fatalf("last %q", tr.lastClip)
	}
	uhid := []byte{scrcpy.DeviceUHIDOutput, 0, 1, 0, 0}
	if r, err := tr.OnDeviceMessage(uhid); err != nil || r != nil {
		t.Fatalf("uhid ignore")
	}
}

func TestKeyPressSplits(t *testing.T) {
	tr := NewTranslator()
	msgs, _, err := tr.Translate(Key{Seq: 1, Action: 2, Keycode: 4, MetaState: 0})
	if err != nil || len(msgs) != 2 {
		t.Fatalf("%v n=%d", err, len(msgs))
	}
	if msgs[0][1] != 0 || msgs[1][1] != 1 {
		t.Fatalf("down/up %x %x", msgs[0], msgs[1])
	}
}

func TestPingPong(t *testing.T) {
	tr := NewTranslator()
	_, reply, err := tr.Translate(Ping{Seq: 9, ClientTs: 77})
	if err != nil || reply[0] != TypePong {
		t.Fatalf("%v %x", err, reply)
	}
	if binary.BigEndian.Uint16(reply[1:3]) != 9 || binary.BigEndian.Uint32(reply[3:7]) != 77 {
		t.Fatalf("%x", reply)
	}
}

func TestResetVideoRateLimit(t *testing.T) {
	tr := NewTranslator()
	now := time.Unix(1000, 0)
	tr.now = func() time.Time { return now }
	first, _, _ := tr.Translate(DeviceAction{Seq: 1, Action: ActionResetVideo})
	if len(first) != 1 || first[0][0] != scrcpy.TypeResetVideo {
		t.Fatalf("first %x", first)
	}
	second, reply, _ := tr.Translate(DeviceAction{Seq: 2, Action: ActionResetVideo})
	if len(second) != 0 || reply[0] != TypeAck {
		t.Fatalf("merged %x reply %x", second, reply)
	}
	now = now.Add(time.Second)
	third, _, _ := tr.Translate(DeviceAction{Seq: 3, Action: ActionResetVideo})
	if len(third) != 1 {
		t.Fatalf("after 1s")
	}
}

func TestScrollClipboardAndActions(t *testing.T) {
	tr := NewTranslator()
	e := tr.SetVideoSize(720, 1280)
	msgs, _, err := tr.Translate(Scroll{X: 0, Y: 65535, H: 256, V: -256, Epoch: e})
	if err != nil || len(msgs) != 1 || msgs[0][0] != scrcpy.TypeInjectScrollEvent {
		t.Fatalf("scroll %v %x", err, msgs)
	}
	old, _, _ := tr.Translate(Scroll{X: 0, Y: 0, H: 0, V: 0, Epoch: e - 1})
	if len(old) != 0 {
		t.Fatalf("old scroll")
	}
	msgs, _, err = tr.Translate(TouchMoveBatch{Epoch: e, Points: []TouchPoint{{Slot: 0, X: 1, Y: 2, Pressure: 3}}})
	if err != nil || len(msgs) != 1 || msgs[0][1] != 2 {
		t.Fatalf("move %v", err)
	}
	msgs, _, err = tr.Translate(Key{Seq: 1, Action: 0, Keycode: 4})
	if err != nil || len(msgs) != 1 || msgs[0][1] != 0 {
		t.Fatalf("key down")
	}
	msgs, reply, err := tr.Translate(ClipboardSet{Seq: 8, Paste: true, Text: "clip"})
	if err != nil || len(msgs) != 1 || msgs[0][0] != scrcpy.TypeSetClipboard || reply != nil {
		t.Fatalf("clipset")
	}
	for _, a := range []uint8{
		ActionBackOrScreenOn, ActionExpandNotifications, ActionExpandSettings,
		ActionCollapsePanels, ActionRotate, ActionStartApp,
	} {
		da := DeviceAction{Seq: 1, Action: a, PackageName: "com.android.settings"}
		msgs, reply, err = tr.Translate(da)
		if err != nil || len(msgs) == 0 || reply[0] != TypeAck {
			t.Fatalf("action %d %v n=%d", a, err, len(msgs))
		}
	}
	_, reply, _ = tr.Translate(DeviceAction{Seq: 1, Action: 99})
	if reply[0] != TypeError {
		t.Fatalf("bad action")
	}
	_, reply, _ = tr.Translate(VideoMeta{})
	if reply[0] != TypeError {
		t.Fatalf("s2c translate")
	}
	if _, err := tr.OnDeviceMessage(nil); err == nil {
		t.Fatal("empty device")
	}
}

func TestMapCoordBeforeSize(t *testing.T) {
	tr := NewTranslator()
	if tr.mapCoord(65535) != 0 || tr.mapCoordY(65535) != 0 {
		t.Fatal("expected zeros")
	}
}

func TestBackpressure(t *testing.T) {
	tr := NewTranslator()
	now := time.Unix(2000, 0)
	tr.now = func() time.Time { return now }
	tr.tokens = 0
	tr.lastFill = now
	_, reply, err := tr.Translate(Ping{Seq: 1, ClientTs: 1})
	if err != nil || reply[0] != TypeError {
		t.Fatalf("%v %x", err, reply)
	}
	if !bytes.Contains(reply, []byte(CodeBackpressure)) {
		t.Fatalf("code %q", reply)
	}
	_, reply2, _ := tr.Translate(Ping{Seq: 2, ClientTs: 2})
	if reply2 != nil {
		t.Fatalf("second bp in same second: %x", reply2)
	}
}

func TestSameSizeKeepsEpoch(t *testing.T) {
	tr := NewTranslator()
	first := tr.SetVideoSize(576, 1280)
	for i := 0; i < 5; i++ {
		if got := tr.SetVideoSize(576, 1280); got != first {
			t.Fatalf("reset %d moved epoch %d -> %d", i, first, got)
		}
	}
	down, _, err := tr.Translate(Touch{Action: 0, Slot: 0, X: 1, Y: 1, Pressure: 255, Epoch: first})
	if err != nil || len(down) != 1 {
		t.Fatalf("down after resets dropped: err=%v n=%d", err, len(down))
	}
	if got := tr.SetVideoSize(1280, 576); got != first+1 {
		t.Fatalf("rotation epoch %d, want %d", got, first+1)
	}
}
