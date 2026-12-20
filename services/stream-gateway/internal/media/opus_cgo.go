//go:build opus

package media

import (
	"encoding/binary"
	"fmt"

	"github.com/hraban/opus"
)

type libopusEncoder struct {
	enc *opus.Encoder
	pcm []int16
	out []byte
}

// NewOpusEncoder builds a 48 kHz stereo low-delay encoder at 64 kbit/s.
func NewOpusEncoder() (OpusEncoder, error) {
	enc, err := opus.NewEncoder(AudioSampleRate, AudioChannels, opus.AppRestrictedLowdelay)
	if err != nil {
		return nil, fmt.Errorf("opus encoder: %w", err)
	}
	if err := enc.SetBitrate(64000); err != nil {
		return nil, fmt.Errorf("opus bitrate: %w", err)
	}
	return &libopusEncoder{
		enc: enc,
		pcm: make([]int16, frameSamples*AudioChannels),
		out: make([]byte, 4000),
	}, nil
}

func (e *libopusEncoder) Encode(pcm []byte) ([]byte, error) {
	if len(pcm) != FrameBytes {
		return nil, fmt.Errorf("opus frame is %d bytes, want %d", len(pcm), FrameBytes)
	}
	for i := range e.pcm {
		e.pcm[i] = int16(binary.LittleEndian.Uint16(pcm[2*i:]))
	}
	n, err := e.enc.Encode(e.pcm, e.out)
	if err != nil {
		return nil, fmt.Errorf("opus encode: %w", err)
	}
	return append([]byte(nil), e.out[:n]...), nil
}
