package scrcpy

import (
	"encoding/binary"
	"math/rand"
	"testing"
)

func TestVideoDemuxerRandomChunks(t *testing.T) {
	stream := videoFixture(720, 1280)
	got := feedVideo(t, stream)
	if len(got) != 3 {
		t.Fatalf("events = %d, want session + config + keyframe", len(got))
	}
	session, ok := got[0].(SessionInfo)
	if !ok || session.Width != 720 || session.Height != 1280 {
		t.Fatalf("session = %#v", got[0])
	}
	config, ok := got[1].(VideoPacket)
	if !ok || !config.Config || config.KeyFrame || len(config.Data) == 0 {
		t.Fatalf("config = %#v", got[1])
	}
	frame, ok := got[2].(VideoPacket)
	if !ok || frame.Config || !frame.KeyFrame || frame.PTS != 33_000 {
		t.Fatalf("frame = %#v", got[2])
	}
	if string(frame.Data) != "idr" {
		t.Fatalf("frame data = %q", frame.Data)
	}
}

func TestVideoDemuxerSecondSession(t *testing.T) {
	var stream []byte
	stream = append(stream, putU32(CodecH264)...)
	stream = append(stream, sessionMeta(0x80000000, 720, 1280)...)
	stream = append(stream, sessionMeta(0x80000001, 1280, 720)...)
	got := feedVideo(t, stream)
	if len(got) != 2 {
		t.Fatalf("events = %#v", got)
	}
	second := got[1].(SessionInfo)
	if second.Width != 1280 || second.Height != 720 {
		t.Fatalf("rotated session = %#v", second)
	}
}

func TestVideoDemuxerDisabled(t *testing.T) {
	d := &VideoDemuxer{}
	_, err := d.Feed(putU32(1))
	if err == nil {
		t.Fatal("expected disabled stream")
	}
}

func TestAudioDemuxerRandomChunks(t *testing.T) {
	var stream []byte
	stream = append(stream, putU32(CodecRaw)...)
	stream = append(stream, frameMeta(true, false, 0, []byte("cfg"))...)
	stream = append(stream, frameMeta(false, false, 20_000, []byte("pcm"))...)
	got := feedAudio(t, stream)
	if len(got) != 2 || !got[0].Config || got[1].Config || got[1].PTS != 20_000 || string(got[1].Data) != "pcm" {
		t.Fatalf("audio = %#v", got)
	}
}

func feedVideo(t *testing.T, stream []byte) []any {
	t.Helper()
	d := &VideoDemuxer{}
	var got []any
	for _, chunk := range splitRand(stream) {
		ev, err := d.Feed(chunk)
		if err != nil {
			t.Fatalf("feed: %v", err)
		}
		got = append(got, ev...)
	}
	return got
}

func feedAudio(t *testing.T, stream []byte) []AudioPacket {
	t.Helper()
	d := &AudioDemuxer{}
	var got []AudioPacket
	for _, chunk := range splitRand(stream) {
		ev, err := d.Feed(chunk)
		if err != nil {
			t.Fatalf("feed: %v", err)
		}
		got = append(got, ev...)
	}
	return got
}

func videoFixture(width, height uint32) []byte {
	var stream []byte
	stream = append(stream, putU32(CodecH264)...)
	stream = append(stream, sessionMeta(0x80000000, width, height)...)
	stream = append(stream, frameMeta(true, false, 0, []byte{0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1f})...)
	stream = append(stream, frameMeta(false, true, 33_000, []byte("idr"))...)
	return stream
}

func sessionMeta(flag, width, height uint32) []byte {
	buf := make([]byte, 12)
	binary.BigEndian.PutUint32(buf[0:], flag)
	binary.BigEndian.PutUint32(buf[4:], width)
	binary.BigEndian.PutUint32(buf[8:], height)
	return buf
}

func frameMeta(config, key bool, pts uint64, payload []byte) []byte {
	var flags uint64
	if config {
		flags = flagConfig
	} else {
		flags = pts
		if key {
			flags |= flagKey
		}
	}
	buf := make([]byte, 12+len(payload))
	binary.BigEndian.PutUint64(buf[0:], flags)
	binary.BigEndian.PutUint32(buf[8:], uint32(len(payload)))
	copy(buf[12:], payload)
	return buf
}

func putU32(v uint32) []byte {
	buf := make([]byte, 4)
	binary.BigEndian.PutUint32(buf, v)
	return buf
}

func splitRand(stream []byte) [][]byte {
	rng := rand.New(rand.NewSource(7))
	var chunks [][]byte
	for len(stream) > 0 {
		n := rng.Intn(5) + 1
		if n > len(stream) {
			n = len(stream)
		}
		chunks = append(chunks, append([]byte(nil), stream[:n]...))
		stream = stream[n:]
	}
	return chunks
}
