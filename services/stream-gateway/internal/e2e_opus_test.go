//go:build opus

package e2e

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"

	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/bridge"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/peer"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/signaling"
)

// Run in the build image: go test -tags opus ./internal/
func TestStreamSessionCarriesOpusAudio(t *testing.T) {
	const key = "0123456789abcdef0123456789abcdef"
	fake := httptest.NewServer(fakeBridge(key, make(chan []byte, 32)))
	defer fake.Close()
	engine, err := peer.NewEngine("127.0.0.1", "127.0.0.1", 0)
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	gateway := httptest.NewServer(signaling.New(signaling.Options{
		MaxSessions: 2,
		Bridge:      bridge.New(fake.URL, key),
		Peer:        engine,
		PostTimeout: 8 * time.Second,
	}))
	defer gateway.Close()

	m := &webrtc.MediaEngine{}
	if err := m.RegisterDefaultCodecs(); err != nil {
		t.Fatal(err)
	}
	api := webrtc.NewAPI(webrtc.WithMediaEngine(m), webrtc.WithSettingEngine(loopbackEngine()))
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeVideo, webrtc.RTPCodecTypeAudio} {
		if _, err := pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{
			Direction: webrtc.RTPTransceiverDirectionRecvonly,
		}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pc.CreateDataChannel("input", nil); err != nil {
		t.Fatal(err)
	}
	audio := make(chan int, 1)
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		if track.Kind() != webrtc.RTPCodecTypeAudio {
			return
		}
		got := 0
		for got < 10 {
			_ = track.SetReadDeadline(time.Now().Add(3 * time.Second))
			pkt, _, err := track.ReadRTP()
			if err != nil {
				return
			}
			if len(pkt.Payload) > 0 {
				got++
			}
		}
		if track.Codec().MimeType != webrtc.MimeTypeOpus {
			return
		}
		audio <- got
	})
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	<-webrtc.GatheringCompletePromise(pc)
	body := `{"controlSessionId":"00000000-0000-4000-8000-0000000000aa","ticket":"ticket-1","profile":"standard","offer":{"type":"offer","sdp":` + jsonString(pc.LocalDescription().SDP) + `}}`
	req, _ := http.NewRequest(http.MethodPost, gateway.URL+"/stream/v1/sessions", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer session-token")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var opened struct {
		Data struct {
			Answer struct {
				SDP string `json:"sdp"`
			} `json:"answer"`
			Audio struct {
				Enabled bool `json:"enabled"`
			} `json:"audio"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&opened); err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusCreated || !opened.Data.Audio.Enabled {
		t.Fatalf("status %d audio.enabled=%v", resp.StatusCode, opened.Data.Audio.Enabled)
	}
	if !strings.Contains(opened.Data.Answer.SDP, "opus/48000/2") {
		t.Fatalf("answer has no opus track:\n%s", opened.Data.Answer.SDP)
	}
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: opened.Data.Answer.SDP}); err != nil {
		t.Fatal(err)
	}
	select {
	case n := <-audio:
		t.Logf("received %d opus packets", n)
	case <-time.After(8 * time.Second):
		t.Fatal("no opus audio")
	}
}
