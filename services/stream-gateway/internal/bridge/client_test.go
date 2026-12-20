package bridge

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// LAN 2026-09-26: raw audio arrives from scrcpy in socket chunks above 32 KiB,
// coder/websocket's default read limit, and every stream ended about a second
// after the first frame.
func TestSocketReadsFramesLargerThanTheDefaultLimit(t *testing.T) {
	payload := bytes.Repeat([]byte{0xAB}, 200*1024)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{subprotocol}})
		if err != nil {
			t.Errorf("accept: %v", err)
			return
		}
		defer conn.CloseNow()
		frame := append([]byte{0x01}, payload...)
		if err := conn.Write(r.Context(), websocket.MessageBinary, frame); err != nil {
			t.Errorf("write: %v", err)
		}
		for {
			if _, _, err := conn.Read(r.Context()); err != nil {
				return
			}
		}
	}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	sock, err := New(srv.URL, "k").Dial(ctx, "bs_test")
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer sock.Close()
	ch, got, err := sock.Read(ctx)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if ch != 0x01 || len(got) != len(payload) {
		t.Fatalf("channel=%d len=%d, want 1 and %d", ch, len(got), len(payload))
	}
}
