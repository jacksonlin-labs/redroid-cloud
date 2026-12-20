package imagebuild

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// flakyServer serves body after dropping the first drops connections the way
// the proxy did (EOF before any response).
func flakyServer(t *testing.T, drops int32, status int, body string) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if calls.Add(1) <= drops {
			connection, _, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Fatal(err)
			}
			_ = connection.Close()
			return
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(server.Close)
	return server, &calls
}

func sum(body string) string {
	digest := sha256.Sum256([]byte(body))
	return hex.EncodeToString(digest[:])
}

func TestDownloadRetriesADroppedConnection(t *testing.T) {
	server, calls := flakyServer(t, 2, http.StatusOK, "payload")
	builder := newTestBuilder(t, nil, strings.Repeat("0", 64), strings.Repeat("0", 64), &fakeDocker{})

	file, err := builder.download(context.Background(), Asset{URL: server.URL, SHA256: sum("payload")})
	if err != nil {
		t.Fatalf("download() error = %v", err)
	}
	defer cleanup(file)
	got, _ := io.ReadAll(file)
	if string(got) != "payload" || calls.Load() != 3 {
		t.Fatalf("got %q after %d calls", got, calls.Load())
	}
}

func TestDownloadGivesUpAfterTheLastAttempt(t *testing.T) {
	server, calls := flakyServer(t, 10, http.StatusOK, "payload")
	builder := newTestBuilder(t, nil, strings.Repeat("0", 64), strings.Repeat("0", 64), &fakeDocker{})

	if _, err := builder.download(context.Background(), Asset{URL: server.URL, SHA256: sum("payload")}); err == nil {
		t.Fatal("download() succeeded against a server that never answers")
	}
	if calls.Load() != 3 {
		t.Fatalf("calls = %d, want 3", calls.Load())
	}
}

// A 4xx and a wrong checksum are answers, not accidents: one request each.
func TestDownloadDoesNotRetryAnAnswer(t *testing.T) {
	for name, test := range map[string]struct {
		status int
		sha    string
		want   error
	}{
		"not found":      {status: http.StatusNotFound, sha: sum("payload")},
		"wrong checksum": {status: http.StatusOK, sha: strings.Repeat("a", 64), want: ErrChecksum},
	} {
		t.Run(name, func(t *testing.T) {
			server, calls := flakyServer(t, 0, test.status, "payload")
			builder := newTestBuilder(t, nil, strings.Repeat("0", 64), strings.Repeat("0", 64), &fakeDocker{})

			_, err := builder.download(context.Background(), Asset{URL: server.URL, SHA256: test.sha})
			if err == nil || (test.want != nil && !errors.Is(err, test.want)) {
				t.Fatalf("download() error = %v", err)
			}
			if calls.Load() != 1 {
				t.Fatalf("calls = %d, want 1", calls.Load())
			}
		})
	}
}

func TestDownloadRetriesAServerError(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if calls.Add(1) == 1 {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		_, _ = io.WriteString(w, "payload")
	}))
	t.Cleanup(server.Close)
	builder := newTestBuilder(t, nil, strings.Repeat("0", 64), strings.Repeat("0", 64), &fakeDocker{})

	file, err := builder.download(context.Background(), Asset{URL: server.URL, SHA256: sum("payload")})
	if err != nil {
		t.Fatalf("download() error = %v", err)
	}
	cleanup(file)
	if calls.Load() != 2 {
		t.Fatalf("calls = %d, want 2", calls.Load())
	}
}
