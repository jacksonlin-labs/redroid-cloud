package media

import (
	"errors"
	"time"
)

// scrcpy's raw audio is 48 kHz, stereo, signed 16-bit little-endian.
const (
	AudioSampleRate = 48000
	AudioChannels   = 2
	// OpusFrame is the duration of one Opus packet.
	OpusFrame = 20 * time.Millisecond
	// frameSamples is samples per channel in one 20 ms frame.
	frameSamples = AudioSampleRate / 50
	// FrameBytes is one 20 ms frame of interleaved s16le stereo PCM.
	FrameBytes = frameSamples * AudioChannels * 2
)

// ErrOpusUnavailable is returned by NewOpusEncoder in builds without the
// "opus" tag (libopus is cgo; local builds and tests do not need it).
var ErrOpusUnavailable = errors.New("opus encoder not built in (build with -tags opus)")

// OpusEncoder turns one FrameBytes chunk of PCM into one Opus packet.
type OpusEncoder interface {
	Encode(pcm []byte) ([]byte, error)
}

// PCMFramer cuts a byte stream of s16le stereo PCM into 20 ms frames.
// scrcpy packets have arbitrary sizes, so bytes carry over between calls.
type PCMFramer struct {
	buf []byte
}

// Push appends PCM and returns every complete frame; each returned slice is
// its own copy.
func (f *PCMFramer) Push(pcm []byte) [][]byte {
	f.buf = append(f.buf, pcm...)
	var frames [][]byte
	for len(f.buf) >= FrameBytes {
		frame := make([]byte, FrameBytes)
		copy(frame, f.buf[:FrameBytes])
		frames = append(frames, frame)
		f.buf = f.buf[FrameBytes:]
	}
	if len(f.buf) == 0 {
		f.buf = nil
	}
	return frames
}
