package signaling

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/bridge"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/peer"
)

var (
	sessionPath = regexp.MustCompile(`^/stream/v1/sessions/([^/]+)$`)
	streamID    = regexp.MustCompile(`^st_[0-9A-HJKMNP-TV-Z]{26}$`)
	uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
)

var profiles = map[string]struct {
	maxSize int
	bitRate int
	maxFps  int
}{
	"smooth":   {960, 2_000_000, 30},
	"standard": {1280, 4_000_000, 30},
	"high":     {1920, 8_000_000, 30},
}

type Bridge interface {
	Open(ctx context.Context, req bridge.OpenRequest) (bridge.Opened, error)
	Dial(ctx context.Context, streamID string) (*bridge.Socket, error)
	Delete(ctx context.Context, streamID, reason string) error
}

type Negotiator interface {
	Start(ctx context.Context, in peer.StartInput) (peer.StartResult, error)
}

type Options struct {
	MaxSessions int
	Bridge      Bridge
	Peer        Negotiator
	PostTimeout time.Duration
	ICETimeout  time.Duration
	FailTimeout time.Duration
}

type Server struct {
	opt      Options
	mu       sync.Mutex
	sessions map[string]*live
}

type live struct {
	bridgeID  string
	tokenHash [32]byte
	stop      func(string)
}

func New(opt Options) *Server {
	if opt.PostTimeout == 0 {
		opt.PostTimeout = 10 * time.Second
	}
	return &Server{opt: opt, sessions: map[string]*live{}}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/stream/v1/health":
		s.health(w)
	case r.Method == http.MethodPost && r.URL.Path == "/stream/v1/sessions":
		s.open(w, r)
	case r.Method == http.MethodDelete && sessionPath.MatchString(r.URL.Path):
		s.close(w, r)
	default:
		writeError(w, http.StatusNotFound, "STREAM_NOT_FOUND", "route not found")
	}
}

func (s *Server) health(w http.ResponseWriter) {
	s.mu.Lock()
	n := len(s.sessions)
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "sessions": n})
}

func (s *Server) open(w http.ResponseWriter, r *http.Request) {
	token, ok := bearer(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "AUTH_REQUIRED", "missing bearer")
		return
	}
	body, err := decodePost(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, "INVALID_ARGUMENT", "invalid session request")
		return
	}
	profile, ok := profiles[body.Profile]
	if !ok || body.Offer.Type != "offer" || body.Offer.SDP == "" || !uuidPattern.MatchString(body.ControlSessionID) || body.Ticket == "" {
		writeError(w, http.StatusBadRequest, "INVALID_ARGUMENT", "invalid session request")
		return
	}
	id, err := newStreamID()
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "DEVICE_UNAVAILABLE", "stream id")
		return
	}
	s.mu.Lock()
	if len(s.sessions) >= s.opt.MaxSessions {
		s.mu.Unlock()
		writeError(w, http.StatusServiceUnavailable, "STREAM_CAPACITY_EXHAUSTED", "too many streams")
		return
	}
	slot := &live{tokenHash: sha256.Sum256([]byte(token))}
	s.sessions[id] = slot
	s.mu.Unlock()
	failed := true
	defer func() {
		if !failed {
			return
		}
		s.mu.Lock()
		if s.sessions[id] == slot {
			delete(s.sessions, id)
		}
		s.mu.Unlock()
	}()

	ctx, cancel := context.WithTimeout(r.Context(), s.opt.PostTimeout)
	defer cancel()
	opened, err := s.opt.Bridge.Open(ctx, bridge.OpenRequest{
		ControlSessionID: body.ControlSessionID,
		Ticket:           body.Ticket,
		WebSessionToken:  token,
		MaxSize:          profile.maxSize,
		BitRate:          profile.bitRate,
		MaxFps:           profile.maxFps,
	})
	if err != nil {
		writeBridge(w, err)
		return
	}
	sock, err := s.opt.Bridge.Dial(ctx, opened.StreamID)
	if err != nil {
		_ = s.opt.Bridge.Delete(context.Background(), opened.StreamID, "DEVICE_UNAVAILABLE")
		writeBridge(w, err)
		return
	}
	var result peer.StartResult
	result, err = s.opt.Peer.Start(ctx, peer.StartInput{
		OfferSDP: body.Offer.SDP,
		Audio:    opened.AudioEnabled,
		Socket:   sock,
		ICEWait:  s.opt.ICETimeout,
		FailWait: s.opt.FailTimeout,
		OnEnded: func(reason string) {
			s.finish(id, opened.StreamID, reason)
		},
	})
	if err != nil {
		_ = sock.Close()
		_ = s.opt.Bridge.Delete(context.Background(), opened.StreamID, "DEVICE_UNAVAILABLE")
		writeError(w, http.StatusGatewayTimeout, "STREAM_START_TIMEOUT", "stream did not start")
		return
	}
	slot.bridgeID = opened.StreamID
	slot.stop = result.Stop
	failed = false
	writeJSON(w, http.StatusCreated, map[string]any{
		"data": map[string]any{
			"streamId": id,
			"answer":   map[string]string{"type": "answer", "sdp": result.Answer},
			"video":    map[string]any{"epoch": result.Epoch, "width": result.Width, "height": result.Height},
			"audio":    map[string]any{"enabled": result.AudioEnabled},
		},
		"meta": map[string]string{"requestId": requestID()},
	})
}

func (s *Server) close(w http.ResponseWriter, r *http.Request) {
	token, ok := bearer(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "AUTH_REQUIRED", "missing bearer")
		return
	}
	match := sessionPath.FindStringSubmatch(r.URL.Path)
	if len(match) != 2 || !streamID.MatchString(match[1]) {
		writeError(w, http.StatusNotFound, "STREAM_NOT_FOUND", "stream not found")
		return
	}
	sum := sha256.Sum256([]byte(token))
	s.mu.Lock()
	slot := s.sessions[match[1]]
	if slot == nil || subtle.ConstantTimeCompare(slot.tokenHash[:], sum[:]) != 1 {
		s.mu.Unlock()
		writeError(w, http.StatusNotFound, "STREAM_NOT_FOUND", "stream not found")
		return
	}
	stop := slot.stop
	s.mu.Unlock()
	if stop != nil {
		stop("STREAM_CLOSED_BY_CLIENT")
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) finish(id, bridgeID, reason string) {
	s.mu.Lock()
	slot := s.sessions[id]
	if slot != nil {
		delete(s.sessions, id)
	}
	s.mu.Unlock()
	if slot == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = s.opt.Bridge.Delete(ctx, bridgeID, reason)
}

type postBody struct {
	ControlSessionID string `json:"controlSessionId"`
	Ticket           string `json:"ticket"`
	Profile          string `json:"profile"`
	Offer            struct {
		Type string `json:"type"`
		SDP  string `json:"sdp"`
	} `json:"offer"`
}

func decodePost(r *http.Request) (postBody, error) {
	var body postBody
	dec := json.NewDecoder(io.LimitReader(r.Body, 256<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		return postBody{}, err
	}
	return body, nil
}

func bearer(r *http.Request) (string, bool) {
	header := r.Header.Get("Authorization")
	token, ok := strings.CutPrefix(header, "Bearer ")
	if !ok || token == "" || strings.Contains(token, " ") {
		return "", false
	}
	return token, true
}

func writeBridge(w http.ResponseWriter, err error) {
	var be *bridge.Error
	if errors.As(err, &be) {
		writeError(w, be.Status, be.Code, be.Code)
		return
	}
	writeError(w, http.StatusBadGateway, "DEVICE_UNAVAILABLE", "bridge unavailable")
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{"code": code, "message": message},
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("content-type", "application/json; charset=utf-8")
	w.Header().Set("cache-control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

func newStreamID() (string, error) {
	var entropy [10]byte
	if _, err := rand.Read(entropy[:]); err != nil {
		return "", fmt.Errorf("stream id: %w", err)
	}
	now := uint64(time.Now().UnixMilli())
	timePart := make([]byte, 10)
	for i := 9; i >= 0; i-- {
		timePart[i] = crockford[now%32]
		now /= 32
	}
	chars := make([]byte, 16)
	bits := 0
	buf := 0
	pos := 0
	for _, b := range entropy {
		buf = (buf << 8) | int(b)
		bits += 8
		for bits >= 5 && pos < 16 {
			bits -= 5
			chars[pos] = crockford[(buf>>bits)&31]
			pos++
		}
	}
	if pos != 16 {
		return "", fmt.Errorf("stream id entropy")
	}
	return "st_" + string(timePart) + string(chars), nil
}

func requestID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}
