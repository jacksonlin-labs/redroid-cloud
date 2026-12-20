package bridge

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"github.com/coder/websocket"
)

// MaxFrameBytes matches the bridge's STREAM_BACKPRESSURE_BYTES (4 MiB) plus the
// one-byte mux channel. coder/websocket's default read limit is 32 KiB; the
// bridge forwards socket chunks as they arrive, and a raw-audio chunk passes
// that within a second of streaming.
const MaxFrameBytes = 4*1024*1024 + 1

const (
	channelControl = 0x02
	subprotocol    = "redroid-stream-v1"
	keyHeader      = "x-redroid-stream-key"
)

type Error struct {
	Status  int
	Code    string
	Message string
}

func (e *Error) Error() string {
	if e.Message == "" {
		return e.Code
	}
	return e.Code + ": " + e.Message
}

type OpenRequest struct {
	ControlSessionID string
	Ticket           string
	WebSessionToken  string
	MaxSize          int
	BitRate          int
	MaxFps           int
}

type Opened struct {
	StreamID     string
	AudioEnabled bool
}

type Client struct {
	baseURL string
	key     string
	http    *http.Client
}

func New(baseURL, key string) *Client {
	return &Client{baseURL: strings.TrimRight(baseURL, "/"), key: key, http: http.DefaultClient}
}

func (c *Client) Open(ctx context.Context, req OpenRequest) (Opened, error) {
	body, err := json.Marshal(map[string]any{
		"controlSessionId": req.ControlSessionID,
		"ticket":           req.Ticket,
		"webSessionToken":  req.WebSessionToken,
		"video": map[string]int{
			"maxSize": req.MaxSize,
			"bitRate": req.BitRate,
			"maxFps":  req.MaxFps,
		},
	})
	if err != nil {
		return Opened{}, fmt.Errorf("bridge open: %w", err)
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/bridge/v1/service/stream:open", bytes.NewReader(body))
	if err != nil {
		return Opened{}, fmt.Errorf("bridge open: %w", err)
	}
	httpReq.Header.Set("content-type", "application/json")
	httpReq.Header.Set(keyHeader, c.key)
	resp, err := c.http.Do(httpReq)
	if err != nil {
		return Opened{}, fmt.Errorf("bridge open: %w", err)
	}
	defer resp.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return Opened{}, fmt.Errorf("bridge open: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return Opened{}, httpError(resp.StatusCode, payload)
	}
	var parsed struct {
		Data struct {
			StreamID string `json:"streamId"`
			Audio    struct {
				Enabled bool `json:"enabled"`
			} `json:"audio"`
		} `json:"data"`
	}
	if err := json.Unmarshal(payload, &parsed); err != nil {
		return Opened{}, fmt.Errorf("bridge open: %w", err)
	}
	if parsed.Data.StreamID == "" {
		return Opened{}, fmt.Errorf("bridge open: missing stream id")
	}
	return Opened{StreamID: parsed.Data.StreamID, AudioEnabled: parsed.Data.Audio.Enabled}, nil
}

func (c *Client) Delete(ctx context.Context, streamID, reason string) error {
	endpoint := c.baseURL + "/bridge/v1/service/stream/" + url.PathEscape(streamID) + "?reason=" + url.QueryEscape(reason)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodDelete, endpoint, nil)
	if err != nil {
		return fmt.Errorf("bridge delete: %w", err)
	}
	httpReq.Header.Set(keyHeader, c.key)
	resp, err := c.http.Do(httpReq)
	if err != nil {
		return fmt.Errorf("bridge delete: %w", err)
	}
	defer resp.Body.Close()
	payload, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusNoContent && resp.StatusCode != http.StatusOK {
		return httpError(resp.StatusCode, payload)
	}
	return nil
}

func (c *Client) Dial(ctx context.Context, streamID string) (*Socket, error) {
	endpoint, err := wsURL(c.baseURL, streamID)
	if err != nil {
		return nil, err
	}
	conn, _, err := websocket.Dial(ctx, endpoint, &websocket.DialOptions{
		HTTPHeader:   http.Header{keyHeader: []string{c.key}},
		Subprotocols: []string{subprotocol},
	})
	if err != nil {
		return nil, fmt.Errorf("bridge dial: %w", err)
	}
	conn.SetReadLimit(MaxFrameBytes)
	return &Socket{conn: conn}, nil
}

func wsURL(base, streamID string) (string, error) {
	parsed, err := url.Parse(base)
	if err != nil {
		return "", fmt.Errorf("bridge url: %w", err)
	}
	switch parsed.Scheme {
	case "http":
		parsed.Scheme = "ws"
	case "https":
		parsed.Scheme = "wss"
	default:
		return "", fmt.Errorf("bridge url scheme %s", parsed.Scheme)
	}
	parsed.Path = "/bridge/v1/service/stream/" + url.PathEscape(streamID)
	parsed.RawQuery = ""
	return parsed.String(), nil
}

func httpError(status int, payload []byte) error {
	var parsed struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	_ = json.Unmarshal(payload, &parsed)
	if parsed.Error.Code == "" {
		parsed.Error.Code = "DEVICE_UNAVAILABLE"
	}
	return &Error{Status: status, Code: parsed.Error.Code, Message: parsed.Error.Message}
}

type Socket struct {
	conn *websocket.Conn
	mu   sync.Mutex
}

func (s *Socket) Read(ctx context.Context) (byte, []byte, error) {
	_, data, err := s.conn.Read(ctx)
	if err != nil {
		return 0, nil, fmt.Errorf("bridge read: %w", err)
	}
	if len(data) < 1 {
		return 0, nil, fmt.Errorf("bridge read: empty mux frame")
	}
	return data[0], append([]byte(nil), data[1:]...), nil
}

func (s *Socket) WriteControl(ctx context.Context, payload []byte) error {
	frame := make([]byte, 1+len(payload))
	frame[0] = channelControl
	copy(frame[1:], payload)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.conn.Write(ctx, websocket.MessageBinary, frame); err != nil {
		return fmt.Errorf("bridge write: %w", err)
	}
	return nil
}

func (s *Socket) Close() error {
	return s.conn.Close(websocket.StatusNormalClosure, "")
}

type Closed struct {
	Reason string
}

func (e *Closed) Error() string { return "stream closed: " + e.Reason }

func ParseClosed(payload []byte) (string, error) {
	var event struct {
		Type   string `json:"type"`
		Reason string `json:"reason"`
	}
	if err := json.Unmarshal(payload, &event); err != nil {
		return "", fmt.Errorf("stream.closed: %w", err)
	}
	if event.Type != "stream.closed" || event.Reason == "" {
		return "", fmt.Errorf("stream.closed payload invalid")
	}
	return event.Reason, nil
}
