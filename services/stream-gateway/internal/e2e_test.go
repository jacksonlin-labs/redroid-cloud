package e2e

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"

	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/bridge"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/peer"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/rcinput"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/scrcpy"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/signaling"
)

func TestStreamSession(t *testing.T) {
	start := time.Now()
	const key = "0123456789abcdef0123456789abcdef"
	control := make(chan []byte, 32)
	fake := httptest.NewServer(fakeBridge(key, control))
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

	api, err := clientAPI()
	if err != nil {
		t.Fatal(err)
	}
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	if _, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo, webrtc.RTPTransceiverInit{
		Direction: webrtc.RTPTransceiverDirectionRecvonly,
	}); err != nil {
		t.Fatal(err)
	}
	dc, err := pc.CreateDataChannel("input", nil)
	if err != nil {
		t.Fatal(err)
	}
	dcOpen := make(chan struct{})
	dc.OnOpen(func() {
		select {
		case <-dcOpen:
		default:
			close(dcOpen)
		}
	})
	keyframes := make(chan struct{}, 1)
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for {
			_ = track.SetReadDeadline(time.Now().Add(2 * time.Second))
			pkt, _, err := track.ReadRTP()
			if err != nil {
				return
			}
			if isIDR(pkt.Payload) {
				select {
				case keyframes <- struct{}{}:
				default:
				}
				return
			}
		}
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
	req, err := http.NewRequest(http.MethodPost, gateway.URL+"/stream/v1/sessions", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer session-token")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var opened struct {
		Data struct {
			StreamID string `json:"streamId"`
			Answer   struct {
				Type string `json:"type"`
				SDP  string `json:"sdp"`
			} `json:"answer"`
			Video struct {
				Epoch  uint16 `json:"epoch"`
				Width  uint16 `json:"width"`
				Height uint16 `json:"height"`
			} `json:"video"`
		} `json:"data"`
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&opened); err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status %d code %s message %s", resp.StatusCode, opened.Error.Code, opened.Error.Message)
	}
	if opened.Data.Video.Width != 720 || opened.Data.Video.Height != 1280 || opened.Data.Video.Epoch != 1 {
		t.Fatalf("video meta %#v", opened.Data.Video)
	}
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{
		Type: webrtc.SDPTypeAnswer,
		SDP:  opened.Data.Answer.SDP,
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-keyframes:
	case <-time.After(8 * time.Second):
		t.Fatal("no keyframe")
	}
	select {
	case <-dcOpen:
	case <-time.After(3 * time.Second):
		t.Fatal("datachannel did not open")
	}
	if err := dc.Send(rcinput.Encode(rcinput.Touch{
		Action: 0, Slot: 0, X: 32768, Y: 32768, Pressure: 255, Epoch: 1,
	})); err != nil {
		t.Fatal(err)
	}
	if err := dc.Send(rcinput.Encode(rcinput.Key{Action: 0, Keycode: 4})); err != nil {
		t.Fatal(err)
	}
	down := expectedTouch(0, 32768, 32768, 255)
	keyMsg := scrcpy.InjectKeycode(0, 4, 0, 0)
	waitControl(t, control, down)
	waitControl(t, control, keyMsg)
	if err := dc.Close(); err != nil {
		t.Fatal(err)
	}
	up := expectedTouch(1, 0, 0, 0)
	waitControl(t, control, up)
	if time.Since(start) > 10*time.Second {
		t.Fatalf("e2e took %s", time.Since(start))
	}
}

func waitControl(t *testing.T, frames <-chan []byte, want []byte) {
	t.Helper()
	deadline := time.After(3 * time.Second)
	var got []byte
	for {
		if bytes.Contains(got, want) {
			return
		}
		select {
		case frame := <-frames:
			got = append(got, frame...)
		case <-deadline:
			t.Fatalf("control missing %x in %x", want, got)
		}
	}
}

func expectedTouch(action byte, x, y uint16, pressure uint8) []byte {
	px := int32(math.Round(float64(x) * float64(720-1) / 65535))
	py := int32(math.Round(float64(y) * float64(1280-1) / 65535))
	p := float64(pressure) / 255
	if action == 1 {
		p = 0
		px, py = 0, 0
	}
	return scrcpy.InjectTouchEvent(action, 0, px, py, 720, 1280, p, 0, 0)
}

func isIDR(payload []byte) bool {
	if len(payload) == 0 {
		return false
	}
	kind := payload[0] & 0x1f
	if kind == 5 {
		return true
	}
	if kind == 28 && len(payload) > 1 && payload[1]&0x1f == 5 {
		return true
	}
	if kind != 24 {
		return false
	}
	rest := payload[1:]
	for len(rest) >= 2 {
		n := int(rest[0])<<8 | int(rest[1])
		rest = rest[2:]
		if n <= 0 || n > len(rest) {
			return false
		}
		if rest[0]&0x1f == 5 {
			return true
		}
		rest = rest[n:]
	}
	return false
}

func jsonString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func clientAPI() (*webrtc.API, error) {
	m := &webrtc.MediaEngine{}
	if err := m.RegisterCodec(webrtc.RTPCodecParameters{
		RTPCodecCapability: webrtc.RTPCodecCapability{
			MimeType:    webrtc.MimeTypeH264,
			ClockRate:   90000,
			SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
			RTCPFeedback: []webrtc.RTCPFeedback{
				{Type: "nack"},
				{Type: "nack", Parameter: "pli"},
			},
		},
		PayloadType: 102,
	}, webrtc.RTPCodecTypeVideo); err != nil {
		return nil, err
	}
	return webrtc.NewAPI(
		webrtc.WithMediaEngine(m),
		webrtc.WithSettingEngine(loopbackEngine()),
	), nil
}

func loopbackEngine() webrtc.SettingEngine {
	var se webrtc.SettingEngine
	se.SetIncludeLoopbackCandidate(true)
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	se.SetInterfaceFilter(func(name string) bool {
		return name == "lo0" || strings.HasPrefix(name, "lo")
	})
	return se
}

func fakeBridge(key string, control chan<- []byte) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/bridge/v1/service/stream:open", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-redroid-stream-key") != key {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(`{"data":{"streamId":"bs_teststream00000000000001","audio":{"enabled":true,"sampleRate":48000,"channels":2}}}`))
	})
	mux.HandleFunc("/bridge/v1/service/stream/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
			Subprotocols:       []string{"redroid-stream-v1"},
			InsecureSkipVerify: true,
		})
		if err != nil {
			return
		}
		ctx, cancel := context.WithCancel(context.Background())
		go func() {
			// Raw audio, as scrcpy sends it: codec id, then 20 ms frames.
			if err := conn.Write(ctx, websocket.MessageBinary, append([]byte{0x01}, putU32(scrcpy.CodecRaw)...)); err != nil {
				return
			}
			for n := uint64(0); ; n++ {
				packet := append([]byte{0x01}, frame(false, false, n*20_000, pcmTone(n))...)
				if err := conn.Write(ctx, websocket.MessageBinary, packet); err != nil {
					return
				}
				select {
				case <-ctx.Done():
					return
				case <-time.After(20 * time.Millisecond):
				}
			}
		}()
		go func() {
			stream := videoFixture()
			payload := stream
			for {
				buf := payload
				for len(buf) > 0 {
					n := 5
					if n > len(buf) {
						n = len(buf)
					}
					frame := append([]byte{0x00}, buf[:n]...)
					if err := conn.Write(ctx, websocket.MessageBinary, frame); err != nil {
						return
					}
					buf = buf[n:]
				}
				payload = keyframeReplay()
				select {
				case <-ctx.Done():
					return
				case <-time.After(100 * time.Millisecond):
				}
			}
		}()
		go func() {
			defer cancel()
			defer conn.Close(websocket.StatusNormalClosure, "")
			for {
				_, data, err := conn.Read(ctx)
				if err != nil {
					return
				}
				if len(data) > 1 && data[0] == 0x02 {
					control <- append([]byte(nil), data[1:]...)
				}
			}
		}()
	})
	return mux
}

func videoFixture() []byte {
	var stream []byte
	stream = append(stream, putU32(scrcpy.CodecH264)...)
	stream = append(stream, sessionMeta(0x80000000, 720, 1280)...)
	stream = append(stream, frame(true, false, 0, []byte{0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1f})...)
	stream = append(stream, frame(false, true, 33_000, []byte{0, 0, 0, 1, 0x65, 0x88, 0x84})...)
	return stream
}

func sessionMeta(flag, width, height uint32) []byte {
	buf := make([]byte, 12)
	binary.BigEndian.PutUint32(buf[0:], flag)
	binary.BigEndian.PutUint32(buf[4:], width)
	binary.BigEndian.PutUint32(buf[8:], height)
	return buf
}

func frame(config, key bool, pts uint64, payload []byte) []byte {
	var flags uint64
	if config {
		flags = 1 << 62
	} else {
		flags = pts
		if key {
			flags |= 1 << 61
		}
	}
	buf := make([]byte, 12+len(payload))
	binary.BigEndian.PutUint64(buf[0:], flags)
	binary.BigEndian.PutUint32(buf[8:], uint32(len(payload)))
	copy(buf[12:], payload)
	return buf
}

func keyframeReplay() []byte {
	return frame(false, true, 66_000, []byte{0, 0, 0, 1, 0x65, 0x88, 0x84})
}

func putU32(v uint32) []byte {
	buf := make([]byte, 4)
	binary.BigEndian.PutUint32(buf, v)
	return buf
}

// pcmTone is 20 ms of a 440 Hz stereo tone, frame n of a continuous signal.
func pcmTone(n uint64) []byte {
	const samples = 960
	buf := make([]byte, samples*4)
	for i := 0; i < samples; i++ {
		t := float64(int(n)*samples+i) / 48000
		v := int16(8000 * math.Sin(2*math.Pi*440*t))
		binary.LittleEndian.PutUint16(buf[4*i:], uint16(v))
		binary.LittleEndian.PutUint16(buf[4*i+2:], uint16(v))
	}
	return buf
}
