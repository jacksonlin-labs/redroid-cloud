package signaling

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/bridge"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/peer"
)

type fakeBridge struct {
	openErr error
	opened  bridge.Opened
}

func (f *fakeBridge) Open(context.Context, bridge.OpenRequest) (bridge.Opened, error) {
	if f.openErr != nil {
		return bridge.Opened{}, f.openErr
	}
	if f.opened.StreamID == "" {
		f.opened = bridge.Opened{StreamID: "bs_test", AudioEnabled: true}
	}
	return f.opened, nil
}

func (f *fakeBridge) Dial(context.Context, string) (*bridge.Socket, error) {
	return nil, nil
}

func (f *fakeBridge) Delete(context.Context, string, string) error { return nil }

type fakePeer struct{}

// The fake stands for a build with libopus: audio follows the bridge.
func (fakePeer) Start(_ context.Context, in peer.StartInput) (peer.StartResult, error) {
	return peer.StartResult{
		AudioEnabled: in.Audio,
		Answer:       "v=0\r\n",
		Epoch:        1,
		Width:        720,
		Height:       1280,
		Stop:         func(string) {},
	}, nil
}

func TestHealthAndAuth(t *testing.T) {
	srv := New(Options{MaxSessions: 1, Bridge: &fakeBridge{}, Peer: fakePeer{}})
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/stream/v1/health", nil))
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"sessions":0`) {
		t.Fatalf("health %d %s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/stream/v1/sessions", strings.NewReader(`{}`)))
	if rec.Code != 401 || !strings.Contains(rec.Body.String(), "AUTH_REQUIRED") {
		t.Fatalf("auth %d %s", rec.Code, rec.Body.String())
	}
}

func TestReplayedTicket(t *testing.T) {
	srv := New(Options{MaxSessions: 1, Bridge: &fakeBridge{openErr: &bridge.Error{Status: 409, Code: "CONTROL_TICKET_REPLAYED"}}, Peer: fakePeer{}})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/stream/v1/sessions", strings.NewReader(validBody()))
	req.Header.Set("Authorization", "Bearer token")
	srv.ServeHTTP(rec, req)
	if rec.Code != 409 || !strings.Contains(rec.Body.String(), "CONTROL_TICKET_REPLAYED") {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
}

func TestCapacity(t *testing.T) {
	srv := New(Options{MaxSessions: 1, Bridge: &fakeBridge{}, Peer: fakePeer{}})
	first := post(srv)
	if first.Code != 201 {
		t.Fatalf("first %d %s", first.Code, first.Body.String())
	}
	second := post(srv)
	if second.Code != 503 || !strings.Contains(second.Body.String(), "STREAM_CAPACITY_EXHAUSTED") {
		t.Fatalf("second %d %s", second.Code, second.Body.String())
	}
}

func TestDeleteUnknown(t *testing.T) {
	srv := New(Options{MaxSessions: 1, Bridge: &fakeBridge{}, Peer: fakePeer{}})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodDelete, "/stream/v1/sessions/st_00000000000000000000000000", nil)
	req.Header.Set("Authorization", "Bearer token")
	srv.ServeHTTP(rec, req)
	if rec.Code != 404 || !strings.Contains(rec.Body.String(), "STREAM_NOT_FOUND") {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
}

func post(srv *Server) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/stream/v1/sessions", strings.NewReader(validBody()))
	req.Header.Set("Authorization", "Bearer token")
	srv.ServeHTTP(rec, req)
	return rec
}

func validBody() string {
	return `{"controlSessionId":"00000000-0000-4000-8000-0000000000aa","ticket":"t","profile":"standard","offer":{"type":"offer","sdp":"v=0"}}`
}

func TestOpenBodyIsJSON(t *testing.T) {
	rec := post(New(Options{MaxSessions: 2, Bridge: &fakeBridge{}, Peer: fakePeer{}}))
	if rec.Code != 201 {
		t.Fatal(rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"type":"answer"`) || !strings.Contains(rec.Body.String(), `"audio":{"enabled":true}`) {
		t.Fatal(rec.Body.String())
	}
	_, _ = io.ReadAll(rec.Body)
}
