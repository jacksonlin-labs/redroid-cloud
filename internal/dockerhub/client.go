package dockerhub

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const defaultBaseURL = "https://hub.docker.com"

type Client struct {
	baseURL    string
	httpClient *http.Client
}

type Tag struct {
	Name        string     `json:"name"`
	FullSize    int64      `json:"full_size"`
	LastUpdated time.Time  `json:"last_updated"`
	Images      []TagImage `json:"images"`
}

type TagImage struct {
	Architecture string `json:"architecture"`
	OS           string `json:"os"`
	Digest       string `json:"digest"`
	Size         int64  `json:"size"`
}

func NewClient(baseURL string, httpClient *http.Client) *Client {
	if strings.TrimSpace(baseURL) == "" {
		baseURL = defaultBaseURL
	}
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 15 * time.Second}
	}
	return &Client{
		baseURL:    strings.TrimRight(baseURL, "/"),
		httpClient: httpClient,
	}
}

func (client *Client) ListTags(
	ctx context.Context,
	namespace string,
	repository string,
	pageSize int,
) ([]Tag, error) {
	if pageSize < 1 || pageSize > 100 {
		pageSize = 100
	}
	path := fmt.Sprintf(
		"/v2/namespaces/%s/repositories/%s/tags",
		url.PathEscape(namespace),
		url.PathEscape(repository),
	)
	query := url.Values{}
	query.Set("page_size", strconv.Itoa(pageSize))
	query.Set("ordering", "last_updated")
	request, err := http.NewRequestWithContext(
		ctx,
		http.MethodGet,
		client.baseURL+path+"?"+query.Encode(),
		nil,
	)
	if err != nil {
		return nil, fmt.Errorf("build Docker Hub tags request: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	response, err := client.httpClient.Do(request)
	if err != nil {
		return nil, fmt.Errorf("list Docker Hub tags: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		return nil, fmt.Errorf(
			"Docker Hub tags returned %s: %s",
			response.Status,
			strings.TrimSpace(string(body)),
		)
	}
	var body struct {
		Results []Tag `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 4<<20)).Decode(&body); err != nil {
		return nil, fmt.Errorf("decode Docker Hub tags: %w", err)
	}
	return body.Results, nil
}
