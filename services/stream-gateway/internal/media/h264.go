package media

import (
	"time"

	pionmedia "github.com/pion/webrtc/v4/pkg/media"

	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/scrcpy"
)

// Sample is one H.264 access unit ready for a WebRTC sample track. Duration
// is the gap since the previous access unit's PTS, not the time until the
// next one; see Write.
type Sample struct {
	Data     []byte
	Duration time.Duration
}

// SampleWriter is the part of webrtc.TrackLocalStaticSample used here.
type SampleWriter interface {
	WriteSample(pionmedia.Sample) error
}

// Write sends an access unit so its RTP timestamp follows its own PTS.
//
// pion stamps a sample with the current clock and then advances the clock by
// that sample's Duration, so Duration means "time until the next sample". A
// screen that sits still sends no frames: passing the gap-since-previous as
// Duration put that whole gap on the frame *after* the change, and the
// receiver's jitter buffer held it for seconds (LAN: the App kept showing the
// old screen long after the cloud phone had moved on). An empty sample
// advances pion's clock without sending packets, so move the clock first,
// then send the frame with no duration.
func Write(w SampleWriter, s Sample) error {
	if s.Duration > 0 {
		if err := w.WriteSample(pionmedia.Sample{Duration: s.Duration}); err != nil {
			return err
		}
	}
	return w.WriteSample(pionmedia.Sample{Data: s.Data})
}

// Assembler caches config packets (SPS/PPS) and prepends them to the next
// keyframe. Picture duration is the gap between PTS values in microseconds;
// the first picture uses 33ms.
type Assembler struct {
	config  []byte
	lastPTS uint64
	havePTS bool
}

func (a *Assembler) AccessUnit(p scrcpy.VideoPacket) (Sample, bool) {
	if p.Config {
		a.config = append([]byte(nil), p.Data...)
		return Sample{}, false
	}
	data := p.Data
	if p.KeyFrame && len(a.config) > 0 {
		merged := make([]byte, 0, len(a.config)+len(p.Data))
		merged = append(merged, a.config...)
		merged = append(merged, p.Data...)
		data = merged
	}
	duration := 33 * time.Millisecond
	if a.havePTS && p.PTS > a.lastPTS {
		duration = time.Duration(p.PTS-a.lastPTS) * time.Microsecond
	}
	a.lastPTS = p.PTS
	a.havePTS = true
	return Sample{Data: data, Duration: duration}, true
}
