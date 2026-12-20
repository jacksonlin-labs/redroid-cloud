package proxyrouter

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"
)

var (
	ErrRouterUnavailable = errors.New("proxy router unavailable")
	ErrRouterRejected    = errors.New("proxy router rejected the configuration")
)

// Client talks to the router's loopback REST API. Reloading is a plain HTTP call
// against 127.0.0.1, so the Controller stays unprivileged.
type Client struct {
	endpoint string
	secret   string
	http     *http.Client
}

func NewClient(externalController string, secret string, timeout time.Duration) (*Client, error) {
	if externalController == "" || secret == "" {
		return nil, fmt.Errorf("%w: endpoint and secret are required", ErrInvalidSettings)
	}
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	return &Client{
		endpoint: "http://" + externalController,
		secret:   secret,
		http:     &http.Client{Timeout: timeout},
	}, nil
}

// Reload asks the router to load the config at path.
//
// The router reads the file itself rather than taking the body, so the file must
// already be written and readable by the router's user before this is called.
func (client *Client) Reload(ctx context.Context, path string) error {
	body, err := json.Marshal(map[string]string{"path": path})
	if err != nil {
		return fmt.Errorf("encode reload request: %w", err)
	}
	target := client.endpoint + "/configs?" + url.Values{
		"force": []string{"true"},
	}.Encode()
	request, err := http.NewRequestWithContext(
		ctx,
		http.MethodPut,
		target,
		bytes.NewReader(body),
	)
	if err != nil {
		return fmt.Errorf("build reload request: %w", err)
	}
	request.Header.Set("Authorization", "Bearer "+client.secret)
	request.Header.Set("Content-Type", "application/json")

	response, err := client.http.Do(request)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrRouterUnavailable, err)
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNoContent ||
		response.StatusCode == http.StatusOK {
		return nil
	}
	detail, _ := io.ReadAll(io.LimitReader(response.Body, 2048))
	if response.StatusCode >= 500 {
		return fmt.Errorf(
			"%w: status %d: %s",
			ErrRouterUnavailable,
			response.StatusCode,
			bytes.TrimSpace(detail),
		)
	}
	return fmt.Errorf(
		"%w: status %d: %s",
		ErrRouterRejected,
		response.StatusCode,
		bytes.TrimSpace(detail),
	)
}
