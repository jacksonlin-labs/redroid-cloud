package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
)

type Options struct {
	Platform  string
	Token     string
	Instance  string
	Seconds   int
	AllowHTTP bool
	Client    *http.Client
	Connect   func(context.Context, ConnectInput) (Result, error)
}

type ConnectInput struct {
	Platform  string
	Bearer    string
	SessionID string
	Ticket    string
	Seconds   int
	HTTP      *http.Client
}

type Result struct {
	FirstFrameMs int     `json:"firstFrameMs"`
	FPS          float64 `json:"fps"`
	Kbps         float64 `json:"kbps"`
	Keyframes    int     `json:"keyframes"`
	RttMs        float64 `json:"rttMs"`
	StreamID     string  `json:"-"`
}

func probeTimeout(seconds int) time.Duration {
	return time.Duration(seconds)*time.Second + 30*time.Second
}

func Run(ctx context.Context, opt Options) (result Result, err error) {
	if err := validatePlatform(opt.Platform, opt.AllowHTTP); err != nil {
		return Result{}, err
	}
	if opt.Token == "" || opt.Instance == "" || opt.Seconds <= 0 {
		return Result{}, errors.New("token, instance, and seconds are required")
	}
	client := opt.Client
	if client == nil {
		client = &http.Client{
			Timeout: 20 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return errors.New("redirect refused")
			},
		}
	}
	api := &platformClient{base: opt.Platform, http: client}
	sessionToken, err := api.exchange(ctx, opt.Token)
	if err != nil {
		return Result{}, err
	}
	controlID, err := api.acquire(ctx, sessionToken, opt.Instance)
	if err != nil {
		return Result{}, err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if result.StreamID != "" {
			_ = api.call(cleanup, http.MethodDelete, sessionToken, "/stream/v1/sessions/"+url.PathEscape(result.StreamID), nil, false, nil)
		}
		_ = api.call(cleanup, http.MethodDelete, sessionToken, "/api/v1/control-sessions/"+url.PathEscape(controlID), nil, false, nil)
	}()
	ticket, err := api.ticket(ctx, sessionToken, controlID)
	if err != nil {
		return Result{}, err
	}
	connect := opt.Connect
	if connect == nil {
		connect = connectStream
	}
	result, err = connect(ctx, ConnectInput{
		Platform:  opt.Platform,
		Bearer:    sessionToken,
		SessionID: controlID,
		Ticket:    ticket,
		Seconds:   opt.Seconds,
		HTTP:      client,
	})
	return result, err
}

func validatePlatform(raw string, allowHTTP bool) error {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || parsed.User != nil {
		return errors.New("platform must be an https URL")
	}
	if parsed.Scheme == "https" || (allowHTTP && parsed.Scheme == "http") {
		return nil
	}
	return errors.New("platform must be an https URL")
}

type platformClient struct {
	base string
	http *http.Client
}

func (c *platformClient) exchange(ctx context.Context, apiToken string) (string, error) {
	var data struct {
		SessionToken string `json:"sessionToken"`
	}
	if err := c.call(ctx, http.MethodPost, apiToken, "/api/v1/auth/api-token-session", nil, false, &data); err != nil {
		return "", fmt.Errorf("exchange session: %w", err)
	}
	if data.SessionToken == "" {
		return "", errors.New("exchange session: missing sessionToken")
	}
	return data.SessionToken, nil
}

func (c *platformClient) acquire(ctx context.Context, sessionToken, instance string) (string, error) {
	var data struct {
		ID string `json:"id"`
	}
	body := map[string]any{
		"instanceId":            instance,
		"mode":                  "control",
		"requestedCapabilities": []string{"screen", "input", "clipboard"},
	}
	if err := c.call(ctx, http.MethodPost, sessionToken, "/api/v1/control-sessions", body, true, &data); err != nil {
		return "", fmt.Errorf("acquire control: %w", err)
	}
	if data.ID == "" {
		return "", errors.New("acquire control: missing id")
	}
	return data.ID, nil
}

func (c *platformClient) ticket(ctx context.Context, sessionToken, controlID string) (string, error) {
	var data struct {
		Value string `json:"value"`
	}
	body := map[string]any{"capabilities": []string{"screen", "input"}}
	path := "/api/v1/control-sessions/" + url.PathEscape(controlID) + "/ticket"
	if err := c.call(ctx, http.MethodPost, sessionToken, path, body, false, &data); err != nil {
		return "", fmt.Errorf("sign ticket: %w", err)
	}
	if data.Value == "" {
		return "", errors.New("sign ticket: missing value")
	}
	return data.Value, nil
}

func (c *platformClient) call(ctx context.Context, method, bearer, path string, body any, idempotent bool, out any) error {
	var payload io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		payload = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, payload)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+bearer)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if idempotent {
		key, err := randomKey()
		if err != nil {
			return err
		}
		req.Header.Set("Idempotency-Key", key)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var envelope struct {
			Error struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		_ = json.Unmarshal(raw, &envelope)
		code := envelope.Error.Code
		if code == "" {
			code = "REQUEST_FAILED"
		}
		return fmt.Errorf("%s (%d)", code, resp.StatusCode)
	}
	if out == nil || len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	var envelope struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return fmt.Errorf("decode response: %w", err)
	}
	if err := json.Unmarshal(envelope.Data, out); err != nil {
		return fmt.Errorf("decode response: %w", err)
	}
	return nil
}

func randomKey() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return "p" + hex.EncodeToString(buf), nil
}

func connectStream(ctx context.Context, in ConnectInput) (Result, error) {
	api, err := probeAPI()
	if err != nil {
		return Result{}, err
	}
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return Result{}, err
	}
	var closeOnce sync.Once
	closePC := func() { closeOnce.Do(func() { _ = pc.Close() }) }
	defer closePC()
	if _, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo, webrtc.RTPTransceiverInit{
		Direction: webrtc.RTPTransceiverDirectionRecvonly,
	}); err != nil {
		return Result{}, err
	}
	if _, err := pc.CreateDataChannel("input", nil); err != nil {
		return Result{}, err
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		return Result{}, err
	}
	if err := pc.SetLocalDescription(offer); err != nil {
		return Result{}, err
	}
	select {
	case <-ctx.Done():
		return Result{}, ctx.Err()
	case <-webrtc.GatheringCompletePromise(pc):
	}
	local := pc.LocalDescription()
	started := time.Now()
	var created struct {
		StreamID string `json:"streamId"`
		Answer   struct {
			Type string `json:"type"`
			SDP  string `json:"sdp"`
		} `json:"answer"`
	}
	body := map[string]any{
		"controlSessionId": in.SessionID,
		"ticket":           in.Ticket,
		"profile":          "standard",
		"offer":            map[string]string{"type": local.Type.String(), "sdp": local.SDP},
	}
	caller := &platformClient{base: in.Platform, http: in.HTTP}
	if err := caller.call(ctx, http.MethodPost, in.Bearer, "/stream/v1/sessions", body, false, &created); err != nil {
		return Result{}, fmt.Errorf("offer: %w", err)
	}
	if created.StreamID == "" || created.Answer.SDP == "" {
		return Result{StreamID: created.StreamID}, errors.New("offer: missing answer")
	}
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{
		Type: webrtc.SDPTypeAnswer,
		SDP:  created.Answer.SDP,
	}); err != nil {
		return Result{StreamID: created.StreamID}, fmt.Errorf("answer: %w", err)
	}

	var tally struct {
		sync.Mutex
		frames int
		keys   int
		bytes  int
		first  time.Time
	}
	firstKey := make(chan struct{})
	var keyOnce sync.Once
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for {
			_ = track.SetReadDeadline(time.Now().Add(time.Second))
			pkt, _, err := track.ReadRTP()
			if err != nil {
				return
			}
			frames, keys := classify(pkt.Payload)
			tally.Lock()
			tally.bytes += len(pkt.Payload)
			tally.frames += frames
			if keys > 0 && tally.first.IsZero() {
				tally.first = time.Now()
			}
			tally.keys += keys
			opened := keys > 0 && tally.keys == keys
			tally.Unlock()
			if opened {
				keyOnce.Do(func() { close(firstKey) })
			}
		}
	})
	select {
	case <-ctx.Done():
		return Result{StreamID: created.StreamID}, ctx.Err()
	case <-firstKey:
	case <-time.After(15 * time.Second):
		return Result{StreamID: created.StreamID}, errors.New("no keyframe")
	}
	select {
	case <-ctx.Done():
		return Result{StreamID: created.StreamID}, ctx.Err()
	case <-time.After(time.Duration(in.Seconds) * time.Second):
	}
	rtt := roundTripMs(pc)
	closePC()
	tally.Lock()
	defer tally.Unlock()
	if tally.first.IsZero() || tally.keys == 0 {
		return Result{StreamID: created.StreamID}, errors.New("no keyframe")
	}
	seconds := float64(in.Seconds)
	return Result{
		FirstFrameMs: int(tally.first.Sub(started).Milliseconds()),
		FPS:          float64(tally.frames) / seconds,
		Kbps:         float64(tally.bytes) * 8 / seconds / 1000,
		Keyframes:    tally.keys,
		RttMs:        rtt,
		StreamID:     created.StreamID,
	}, nil
}

func roundTripMs(pc *webrtc.PeerConnection) float64 {
	var rtt float64
	for _, stat := range pc.GetStats() {
		pair, ok := stat.(webrtc.ICECandidatePairStats)
		if ok && pair.Nominated {
			rtt = pair.CurrentRoundTripTime * 1000
		}
	}
	return rtt
}

func probeAPI() (*webrtc.API, error) {
	media := &webrtc.MediaEngine{}
	if err := media.RegisterCodec(webrtc.RTPCodecParameters{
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
	var setting webrtc.SettingEngine
	setting.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	return webrtc.NewAPI(webrtc.WithMediaEngine(media), webrtc.WithSettingEngine(setting)), nil
}

func classify(payload []byte) (frames, keys int) {
	if len(payload) == 0 {
		return 0, 0
	}
	kind := payload[0] & 0x1f
	switch kind {
	case 1, 5:
		return 1, keysOf(kind)
	case 28:
		if len(payload) < 2 || payload[1]&0x40 == 0 {
			return 0, 0
		}
		return 1, keysOf(payload[1] & 0x1f)
	case 24:
		rest := payload[1:]
		for len(rest) >= 2 {
			n := int(rest[0])<<8 | int(rest[1])
			rest = rest[2:]
			if n <= 0 || n > len(rest) {
				return frames, keys
			}
			nal := rest[0] & 0x1f
			if nal == 1 || nal == 5 {
				frames++
				keys += keysOf(nal)
			}
			rest = rest[n:]
		}
		return frames, keys
	default:
		return 0, 0
	}
}

func keysOf(kind byte) int {
	if kind == 5 {
		return 1
	}
	return 0
}
