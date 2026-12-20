package media

import (
	"testing"
	"time"

	pionmedia "github.com/pion/webrtc/v4/pkg/media"

	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/scrcpy"
)

func TestAssemblerCachesConfigUntilKeyframe(t *testing.T) {
	a := &Assembler{}
	delta, ok := a.AccessUnit(scrcpy.VideoPacket{Config: true, Data: []byte{0, 0, 0, 1, 0x67}})
	if ok || delta.Data != nil {
		t.Fatalf("config must not be written, got %#v ok=%v", delta, ok)
	}
	nonKey, ok := a.AccessUnit(scrcpy.VideoPacket{PTS: 0, Data: []byte("p")})
	if !ok || string(nonKey.Data) != "p" || nonKey.Duration != 33*time.Millisecond {
		t.Fatalf("first picture = %#v ok=%v", nonKey, ok)
	}
	key, ok := a.AccessUnit(scrcpy.VideoPacket{KeyFrame: true, PTS: 33_000, Data: []byte("idr")})
	if !ok || string(key.Data) != string([]byte{0, 0, 0, 1, 0x67})+"idr" || key.Duration != 33*time.Millisecond {
		t.Fatalf("keyframe = %#v", key)
	}
}

// pionClock mimics TrackLocalStaticSample: a sample is stamped with the
// current clock, then the clock advances by its Duration; an empty sample
// sends no packet.
type pionClock struct {
	now  time.Duration
	sent []time.Duration
}

func (c *pionClock) WriteSample(s pionmedia.Sample) error {
	if len(s.Data) > 0 {
		c.sent = append(c.sent, c.now)
	}
	c.now += s.Duration
	return nil
}

func TestWriteStampsEachFrameAtItsOwnPTS(t *testing.T) {
	// 30 fps, then the screen sits still for 3 s, then two frames 33 ms apart.
	pts := []uint64{0, 33_000, 66_000, 3_066_000, 3_099_000}
	a := &Assembler{}
	clock := &pionClock{}
	for i, p := range pts {
		s, ok := a.AccessUnit(scrcpy.VideoPacket{KeyFrame: i == 0, PTS: p, Data: []byte{0, 0, 0, 1, 0x65}})
		if !ok {
			t.Fatalf("frame %d dropped", i)
		}
		if err := Write(clock, s); err != nil {
			t.Fatal(err)
		}
	}
	first := clock.sent[0]
	for i, p := range pts {
		want := time.Duration(p)*time.Microsecond + first
		if clock.sent[i] != want {
			t.Fatalf("frame %d stamped at %v, want %v (all: %v)", i, clock.sent[i], want, clock.sent)
		}
	}
}
