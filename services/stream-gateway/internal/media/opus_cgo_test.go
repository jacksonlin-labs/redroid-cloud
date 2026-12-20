//go:build opus

package media

import (
	"encoding/binary"
	"math"
	"testing"

	"github.com/hraban/opus"
)

// Run in the build image: go test -tags opus ./internal/media/
func TestOpusRoundTripKeepsA440HzTone(t *testing.T) {
	enc, err := NewOpusEncoder()
	if err != nil {
		t.Fatal(err)
	}
	dec, err := opus.NewDecoder(AudioSampleRate, AudioChannels)
	if err != nil {
		t.Fatal(err)
	}
	var decoded []int16
	out := make([]int16, frameSamples*AudioChannels)
	for frame := 0; frame < 50; frame++ { // one second
		pcm := make([]byte, FrameBytes)
		for i := 0; i < frameSamples; i++ {
			n := frame*frameSamples + i
			v := int16(12000 * math.Sin(2*math.Pi*440*float64(n)/AudioSampleRate))
			binary.LittleEndian.PutUint16(pcm[4*i:], uint16(v))
			binary.LittleEndian.PutUint16(pcm[4*i+2:], uint16(v))
		}
		packet, err := enc.Encode(pcm)
		if err != nil {
			t.Fatal(err)
		}
		if len(packet) == 0 || len(packet) > 400 {
			t.Fatalf("frame %d: opus packet of %d bytes", frame, len(packet))
		}
		n, err := dec.Decode(packet, out)
		if err != nil {
			t.Fatal(err)
		}
		for i := 0; i < n; i++ {
			decoded = append(decoded, out[2*i])
		}
	}
	// Skip the codec's start-up, then count zero crossings on the left channel.
	tail := decoded[len(decoded)/2:]
	crossings := 0
	for i := 1; i < len(tail); i++ {
		if (tail[i-1] < 0) != (tail[i] < 0) {
			crossings++
		}
	}
	seconds := float64(len(tail)) / AudioSampleRate
	hz := float64(crossings) / 2 / seconds
	if hz < 435 || hz > 445 {
		t.Fatalf("decoded tone is %.1f Hz, want 440±5", hz)
	}
}
