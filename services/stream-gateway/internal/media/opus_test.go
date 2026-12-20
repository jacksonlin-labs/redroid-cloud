package media

import (
	"bytes"
	"testing"
)

func TestPCMFramerCarriesBytesAcrossPackets(t *testing.T) {
	var f PCMFramer
	stream := make([]byte, 3*FrameBytes+100)
	for i := range stream {
		stream[i] = byte(i)
	}
	var frames [][]byte
	// scrcpy chunk sizes are arbitrary: feed odd-sized pieces.
	for off := 0; off < len(stream); {
		end := off + 1234
		if end > len(stream) {
			end = len(stream)
		}
		frames = append(frames, f.Push(stream[off:end])...)
		off = end
	}
	if len(frames) != 3 {
		t.Fatalf("frames = %d, want 3", len(frames))
	}
	for i, frame := range frames {
		if !bytes.Equal(frame, stream[i*FrameBytes:(i+1)*FrameBytes]) {
			t.Fatalf("frame %d is not the contiguous PCM slice", i)
		}
	}
	if len(f.buf) != 100 {
		t.Fatalf("carried %d bytes, want 100", len(f.buf))
	}
}

func TestFrameBytesIsTwentyMillisecondsOfStereo(t *testing.T) {
	if FrameBytes != 3840 {
		t.Fatalf("FrameBytes = %d, want 960 samples x 2 channels x 2 bytes", FrameBytes)
	}
}
