package scrcpy

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

// Captured on LAN from redroid14_x86_64 (OMX.google.h264.encoder) with the
// bridge start command, 2026-09-25. Both files are cut at a byte limit, so the
// last packet is incomplete and stays buffered.
func readFixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "protocol", "scrcpy-4.1", "fixtures", name))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	return data
}

func TestVideoDemuxerRealCapture(t *testing.T) {
	got := feedVideo(t, readFixture(t, "video-h264-standard.bin"))
	if len(got) < 3 {
		t.Fatalf("events = %d", len(got))
	}
	session, ok := got[0].(SessionInfo)
	if !ok || session.Width != 576 || session.Height != 1280 {
		t.Fatalf("first event = %#v, want session 576x1280", got[0])
	}
	config, ok := got[1].(VideoPacket)
	if !ok || !config.Config || !bytes.Contains(config.Data, []byte{0, 0, 0, 1, 0x67}) {
		t.Fatalf("second event is not an SPS config packet: %#v", got[1])
	}
	// Constrained Baseline: profile_idc 66 with constraint_set0 and set1.
	sps := config.Data[bytes.Index(config.Data, []byte{0, 0, 0, 1, 0x67})+5:]
	if sps[0] != 66 || sps[1]&0xC0 != 0xC0 {
		t.Fatalf("profile_idc=%d constraints=%08b, want constrained baseline", sps[0], sps[1])
	}
	var frames, keyframes int
	var lastPTS uint64
	for _, ev := range got[2:] {
		pkt, ok := ev.(VideoPacket)
		if !ok {
			t.Fatalf("unexpected event %#v", ev)
		}
		if pkt.Config {
			continue
		}
		if pkt.PTS < lastPTS {
			t.Fatalf("pts went backwards: %d after %d", pkt.PTS, lastPTS)
		}
		lastPTS = pkt.PTS
		if !bytes.HasPrefix(pkt.Data, []byte{0, 0, 0, 1}) {
			t.Fatalf("frame %d is not Annex-B", frames)
		}
		frames++
		if pkt.KeyFrame {
			keyframes++
		}
	}
	if frames < 30 || keyframes < 1 {
		t.Fatalf("frames=%d keyframes=%d", frames, keyframes)
	}
}

func TestAudioDemuxerRealCapture(t *testing.T) {
	got := feedAudio(t, readFixture(t, "audio-raw.bin"))
	var pcm int
	for _, pkt := range got {
		if pkt.Config {
			continue
		}
		// 48 kHz s16le stereo: whole 4-byte frames only.
		if len(pkt.Data)%4 != 0 {
			t.Fatalf("pcm packet of %d bytes is not whole stereo frames", len(pkt.Data))
		}
		pcm++
	}
	if pcm < 10 {
		t.Fatalf("pcm packets = %d", pcm)
	}
}
