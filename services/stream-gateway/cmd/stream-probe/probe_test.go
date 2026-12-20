package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRunExchangesTicketOffersAndReleases(t *testing.T) {
	const token = "api-token-value-at-least-32-characters"
	const session = "session-token-value-at-least-32-chars"
	var steps []string
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/v1/auth/api-token-session", func(w http.ResponseWriter, r *http.Request) {
		steps = append(steps, "exchange")
		if r.Header.Get("Authorization") != "Bearer "+token {
			t.Errorf("exchange authorization = %q", r.Header.Get("Authorization"))
		}
		writeJSON(w, http.StatusOK, `{"data":{"sessionToken":"`+session+`","expiresAt":"2026-09-22T00:00:00Z","profile":{"username":"probe"}}}`)
	})
	mux.HandleFunc("POST /api/v1/control-sessions", func(w http.ResponseWriter, r *http.Request) {
		steps = append(steps, "acquire")
		if r.Header.Get("Authorization") != "Bearer "+session {
			t.Errorf("acquire authorization")
		}
		if r.Header.Get("Idempotency-Key") == "" {
			t.Errorf("acquire missing Idempotency-Key")
		}
		body := readBody(r)
		if !strings.Contains(body, `"instanceId":"inst-1"`) ||
			!strings.Contains(body, `"screen"`) ||
			!strings.Contains(body, `"clipboard"`) {
			t.Errorf("acquire body = %s", body)
		}
		writeJSON(w, http.StatusCreated, `{"data":{"id":"11111111-1111-4111-8111-111111111111","userId":"22222222-2222-4222-8222-222222222222","instanceId":"inst-1","status":"active","startedAt":null,"lastHeartbeatAt":null,"releasedAt":null,"reason":null,"capabilities":{"control":"supported","dataPlane":"redroid-control-v1"}}}`)
	})
	mux.HandleFunc("POST /api/v1/control-sessions/{id}/ticket", func(w http.ResponseWriter, r *http.Request) {
		steps = append(steps, "ticket")
		if r.PathValue("id") != "11111111-1111-4111-8111-111111111111" {
			t.Errorf("ticket id = %s", r.PathValue("id"))
		}
		body := readBody(r)
		if !strings.Contains(body, `"screen"`) || !strings.Contains(body, `"input"`) {
			t.Errorf("ticket body = %s", body)
		}
		writeJSON(w, http.StatusCreated, `{"data":{"value":"ticket-value-at-least-32-characters-long","expiresAt":"2026-09-22T00:10:00Z","dataPlane":"redroid-control-v1","protocol":"redroid-control-v1","websocketPath":"/ws/v1/control/11111111-1111-4111-8111-111111111111","capabilities":["screen","input"]}}`)
	})
	mux.HandleFunc("DELETE /stream/v1/sessions/{id}", func(w http.ResponseWriter, r *http.Request) {
		steps = append(steps, "delete-stream")
		if r.PathValue("id") != "st_abcdefghijklmnopqrstuvwxyz" {
			t.Errorf("stream id = %s", r.PathValue("id"))
		}
		if r.Header.Get("Authorization") != "Bearer "+session {
			t.Errorf("delete stream authorization")
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("DELETE /api/v1/control-sessions/{id}", func(w http.ResponseWriter, r *http.Request) {
		steps = append(steps, "release")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"data":{}}`))
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	result, err := Run(context.Background(), Options{
		Platform:  server.URL,
		Token:     token,
		Instance:  "inst-1",
		Seconds:   10,
		AllowHTTP: true,
		Connect: func(_ context.Context, in ConnectInput) (Result, error) {
			steps = append(steps, "connect")
			if in.Bearer != session || in.SessionID != "11111111-1111-4111-8111-111111111111" {
				t.Errorf("connect input = %+v", in)
			}
			if in.Ticket != "ticket-value-at-least-32-characters-long" || in.Seconds != 10 {
				t.Errorf("connect ticket/seconds = %+v", in)
			}
			return Result{FirstFrameMs: 40, FPS: 30, Kbps: 800, Keyframes: 3, RttMs: 12, StreamID: "st_abcdefghijklmnopqrstuvwxyz"}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.FirstFrameMs != 40 || result.Keyframes != 3 {
		t.Fatalf("result = %+v", result)
	}
	if strings.Join(steps, ",") != "exchange,acquire,ticket,connect,delete-stream,release" {
		t.Fatalf("steps = %v", steps)
	}
}

func TestRunReleasesControlWhenConnectFails(t *testing.T) {
	var released bool
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/v1/auth/api-token-session", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, `{"data":{"sessionToken":"session-token-value-at-least-32-chars","expiresAt":"2026-09-22T00:00:00Z","profile":{"username":"probe"}}}`)
	})
	mux.HandleFunc("POST /api/v1/control-sessions", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusCreated, `{"data":{"id":"11111111-1111-4111-8111-111111111111","userId":"22222222-2222-4222-8222-222222222222","instanceId":"inst-1","status":"active","startedAt":null,"lastHeartbeatAt":null,"releasedAt":null,"reason":null,"capabilities":{"control":"supported","dataPlane":"redroid-control-v1"}}}`)
	})
	mux.HandleFunc("POST /api/v1/control-sessions/{id}/ticket", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusCreated, `{"data":{"value":"ticket-value-at-least-32-characters-long","expiresAt":"2026-09-22T00:10:00Z","dataPlane":"redroid-control-v1","protocol":"redroid-control-v1","websocketPath":"/ws/v1/control/11111111-1111-4111-8111-111111111111","capabilities":["screen","input"]}}`)
	})
	mux.HandleFunc("DELETE /api/v1/control-sessions/{id}", func(w http.ResponseWriter, _ *http.Request) {
		released = true
		writeJSON(w, http.StatusOK, `{"data":{}}`)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	_, err := Run(context.Background(), Options{
		Platform:  server.URL,
		Token:     "api-token-value-at-least-32-characters",
		Instance:  "inst-1",
		Seconds:   1,
		AllowHTTP: true,
		Connect: func(context.Context, ConnectInput) (Result, error) {
			return Result{}, errors.New("no keyframe")
		},
	})
	if err == nil || !released {
		t.Fatalf("err=%v released=%v", err, released)
	}
}

func TestRunHidesToken(t *testing.T) {
	const token = "api-token-value-at-least-32-characters"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusUnauthorized, `{"error":{"code":"AUTH_REQUIRED","message":"no"}}`)
	}))
	defer server.Close()
	_, err := Run(context.Background(), Options{
		Platform: server.URL, Token: token, Instance: "inst-1", Seconds: 1, AllowHTTP: true,
	})
	if err == nil || strings.Contains(err.Error(), token) {
		t.Fatal(err)
	}
}

func TestRejectsPlainHTTP(t *testing.T) {
	_, err := Run(context.Background(), Options{
		Platform: "http://192.168.10.144", Token: "api-token-value-at-least-32-characters", Instance: "inst-1", Seconds: 1,
	})
	if err == nil {
		t.Fatal("expected https rejection")
	}
}

func TestClassifyAccessUnit(t *testing.T) {
	frames, keys := classify([]byte{0x65, 0x88})
	if frames != 1 || keys != 1 {
		t.Fatalf("idr frames=%d keys=%d", frames, keys)
	}
	frames, keys = classify([]byte{0x41, 0x9a})
	if frames != 1 || keys != 0 {
		t.Fatalf("p frames=%d keys=%d", frames, keys)
	}
	frames, keys = classify([]byte{0x7c, 0x85, 0x88})
	if frames != 0 || keys != 0 {
		t.Fatalf("fu start frames=%d keys=%d", frames, keys)
	}
	frames, keys = classify([]byte{0x7c, 0xc5, 0x88})
	if frames != 1 || keys != 1 {
		t.Fatalf("fu end frames=%d keys=%d", frames, keys)
	}
}

func TestParseFlags(t *testing.T) {
	opt, err := parseArgs([]string{
		"--platform", "https://192.168.10.144",
		"--token-env", "REDROID_API_TOKEN",
		"--instance", "inst-1",
		"--seconds", "10",
	}, func(string) string { return "api-token-value-at-least-32-characters" })
	if err != nil {
		t.Fatal(err)
	}
	if opt.Platform != "https://192.168.10.144" || opt.Instance != "inst-1" || opt.Seconds != 10 {
		t.Fatalf("%+v", opt)
	}
	if _, err := parseArgs([]string{"--platform", "https://192.168.10.144"}, func(string) string { return "x" }); err == nil {
		t.Fatal("expected missing flags")
	}
}

func writeJSON(w http.ResponseWriter, status int, body string) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}

func readBody(r *http.Request) string {
	buf, _ := io.ReadAll(r.Body)
	return string(buf)
}

func TestDeadlineCoversReceiveWindow(t *testing.T) {
	if d := probeTimeout(10); d < 20*time.Second {
		t.Fatal(d)
	}
}
