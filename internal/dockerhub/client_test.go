package dockerhub

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (function roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return function(request)
}

func TestListTagsUsesPublicDockerHubEndpoint(t *testing.T) {
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if request.Method != http.MethodGet ||
			request.URL.Path != "/v2/namespaces/redroid/repositories/redroid/tags" {
			t.Fatalf("request = %s %s", request.Method, request.URL.Path)
		}
		if request.URL.Query().Get("page_size") != "100" ||
			request.URL.Query().Get("ordering") != "last_updated" {
			t.Fatalf("query = %s", request.URL.RawQuery)
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Status:     "200 OK",
			Header:     make(http.Header),
			Body: io.NopCloser(strings.NewReader(`{
			  "results": [{
			    "name": "16.0.0-latest",
			    "full_size": 954537078,
			    "last_updated": "2025-06-29T05:13:02Z",
			    "images": [{
			      "architecture": "amd64",
			      "os": "linux",
			      "digest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
			      "size": 954537078
			    }]
			  }]
			}`)),
		}, nil
	})}

	client := NewClient("https://hub.example", httpClient)
	tags, err := client.ListTags(context.Background(), "redroid", "redroid", 100)
	if err != nil {
		t.Fatalf("ListTags() error = %v", err)
	}
	if len(tags) != 1 || tags[0].Name != "16.0.0-latest" ||
		len(tags[0].Images) != 1 || tags[0].Images[0].Architecture != "amd64" {
		t.Fatalf("tags = %#v", tags)
	}
}
