package docker

import (
	"archive/tar"
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func TestListContainersUsesReadOnlyEndpoint(t *testing.T) {
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if request.Method != http.MethodGet {
			t.Fatalf("method = %s", request.Method)
		}
		if request.URL.Path != "/v1.53/containers/json" {
			t.Fatalf("path = %s", request.URL.Path)
		}
		if request.URL.Query().Get("all") != "true" {
			t.Fatalf("all = %s", request.URL.Query().Get("all"))
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Status:     "200 OK",
			Header:     make(http.Header),
			Body: io.NopCloser(strings.NewReader(`[
			  {
			    "Id": "abc",
			    "Names": ["/redroid-14"],
			    "Image": "redroid/redroid@sha256:example",
			    "State": "running",
			    "Status": "Up 1 hour (healthy)",
			    "Labels": {}
			  }
			]`)),
		}, nil
	})}

	client := NewHTTPClient("http://docker", "1.53", httpClient)
	containers, err := client.ListContainers(context.Background(), true)
	if err != nil {
		t.Fatalf("ListContainers() error = %v", err)
	}
	if len(containers) != 1 || containers[0].Names[0] != "/redroid-14" {
		t.Fatalf("containers = %#v", containers)
	}
}

func TestListImagesUsesReadOnlyEndpoint(t *testing.T) {
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if request.Method != http.MethodGet || request.URL.Path != "/v1.53/images/json" {
			t.Fatalf("request = %s %s", request.Method, request.URL.Path)
		}
		if request.URL.Query().Get("all") != "true" {
			t.Fatalf("all = %s", request.URL.Query().Get("all"))
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Status:     "200 OK",
			Header:     make(http.Header),
			Body: io.NopCloser(strings.NewReader(`[
			  {
			    "Id": "sha256:abc",
			    "RepoTags": ["redroid/redroid:14.0.0-latest"],
			    "RepoDigests": ["redroid/redroid@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
			    "Architecture": "amd64",
			    "Os": "linux",
			    "Size": 123
			  }
			]`)),
		}, nil
	})}

	client := NewHTTPClient("http://docker", "1.53", httpClient)
	images, err := client.ListImages(context.Background(), true)
	if err != nil {
		t.Fatalf("ListImages() error = %v", err)
	}
	if len(images) != 1 || images[0].RepoTags[0] != "redroid/redroid:14.0.0-latest" {
		t.Fatalf("images = %#v", images)
	}
}

func TestListImagesEnrichesMissingPlatformFromReadOnlyInspect(t *testing.T) {
	requests := []string{}
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		requests = append(requests, request.URL.Path)
		if request.Method != http.MethodGet {
			t.Fatalf("method = %s", request.Method)
		}
		switch request.URL.Path {
		case "/v1.53/images/json":
			return &http.Response{
				StatusCode: http.StatusOK,
				Status:     "200 OK",
				Header:     make(http.Header),
				Body: io.NopCloser(strings.NewReader(`[
				  {
				    "Id": "sha256:abc",
				    "RepoTags": ["redroid/redroid:12.0.0-latest"],
				    "RepoDigests": ["redroid/redroid@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
				    "Size": 123
				  }
				]`)),
			}, nil
		case "/v1.53/images/sha256:abc/json":
			return &http.Response{
				StatusCode: http.StatusOK,
				Status:     "200 OK",
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader(`{"Architecture":"amd64","Os":"linux"}`)),
			}, nil
		default:
			t.Fatalf("unexpected path = %s", request.URL.Path)
			return nil, nil
		}
	})}

	client := NewHTTPClient("http://docker", "1.53", httpClient)
	images, err := client.ListImages(context.Background(), true)
	if err != nil {
		t.Fatalf("ListImages() error = %v", err)
	}
	if len(images) != 1 || images[0].Architecture != "amd64" || images[0].OS != "linux" {
		t.Fatalf("images = %#v", images)
	}
	if len(requests) != 2 {
		t.Fatalf("requests = %#v", requests)
	}
}

func TestPullImageUsesDockerCreateEndpoint(t *testing.T) {
	var progress []PullProgress
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if request.Method != http.MethodPost || request.URL.Path != "/v1.53/images/create" {
			t.Fatalf("request = %s %s", request.Method, request.URL.Path)
		}
		if request.URL.Query().Get("fromImage") != "redroid/redroid" ||
			request.URL.Query().Get("tag") != "16.0.0-latest" ||
			request.URL.Query().Get("platform") != "linux/amd64" {
			t.Fatalf("query = %s", request.URL.RawQuery)
		}
		if request.Header.Get("X-Registry-Auth") == "" {
			t.Fatal("missing X-Registry-Auth header")
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Status:     "200 OK",
			Header:     make(http.Header),
			Body: io.NopCloser(strings.NewReader(
				`{"id":"layer-a","status":"Downloading","progressDetail":{"current":50,"total":100}}` + "\n" +
					`{"id":"layer-a","status":"Download complete","progressDetail":{"current":100,"total":100}}` + "\n" +
					`{"status":"Downloaded newer image"}` + "\n",
			)),
		}, nil
	})}

	client := NewHTTPClient("http://docker", "1.53", httpClient)
	if err := client.PullImageWithProgress(
		context.Background(),
		"redroid/redroid",
		"16.0.0-latest",
		"linux/amd64",
		func(value PullProgress) { progress = append(progress, value) },
	); err != nil {
		t.Fatalf("PullImage() error = %v", err)
	}
	if len(progress) != 3 || progress[0].ID != "layer-a" ||
		progress[0].Current != 50 || progress[0].Total != 100 {
		t.Fatalf("progress = %#v", progress)
	}
}

func TestBuildImageUsesTheClassicBuilderWithoutCache(t *testing.T) {
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if request.Method != http.MethodPost || request.URL.Path != "/v1.53/build" {
			t.Fatalf("request = %s %s", request.Method, request.URL.Path)
		}
		query := request.URL.Query()
		if query.Get("version") != "1" || query.Get("nocache") != "1" ||
			query.Get("pull") != "0" || query.Get("t") != "redroid-cloud/redroid:14.0.0-identity-gms-r5" {
			t.Fatalf("query = %s", request.URL.RawQuery)
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Status:     "200 OK",
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader(`{"stream":"Step 1/5 : ARG BASE\n"}` + "\n")),
		}, nil
	})}

	client := NewHTTPClient("http://docker", "1.53", httpClient)
	if err := client.BuildImage(context.Background(), BuildRequest{
		Tag:        "redroid-cloud/redroid:14.0.0-identity-gms-r5",
		Dockerfile: "Dockerfile.gms",
		Context:    strings.NewReader(""),
	}, nil); err != nil {
		t.Fatalf("BuildImage() error = %v", err)
	}
}

func TestPullImageReportsStreamError(t *testing.T) {
	httpClient := &http.Client{Transport: roundTripFunc(func(_ *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Status:     "200 OK",
			Header:     make(http.Header),
			Body: io.NopCloser(strings.NewReader(
				`{"errorDetail":{"message":"manifest unknown"},"error":"manifest unknown"}` + "\n",
			)),
		}, nil
	})}

	client := NewHTTPClient("http://docker", "1.53", httpClient)
	err := client.PullImage(
		context.Background(),
		"redroid/redroid",
		"missing",
		"linux/amd64",
	)
	if err == nil || !strings.Contains(err.Error(), "manifest unknown") {
		t.Fatalf("PullImage() error = %v", err)
	}
}

func TestRemoveImageUsesNonForcedDockerDelete(t *testing.T) {
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if request.Method != http.MethodDelete {
			t.Fatalf("method = %s", request.Method)
		}
		if request.URL.EscapedPath() != "/v1.53/images/redroid%2Fredroid:16.0.0-latest" {
			t.Fatalf("escaped path = %s", request.URL.EscapedPath())
		}
		if request.URL.Query().Get("force") != "false" ||
			request.URL.Query().Get("noprune") != "false" {
			t.Fatalf("query = %s", request.URL.RawQuery)
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Status:     "200 OK",
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader(`[{"Deleted":"sha256:abc"}]`)),
		}, nil
	})}

	client := NewHTTPClient("http://docker", "1.53", httpClient)
	if err := client.RemoveImage(
		context.Background(),
		"redroid/redroid:16.0.0-latest",
	); err != nil {
		t.Fatalf("RemoveImage() error = %v", err)
	}
}

func TestVersionReportsHTTPError(t *testing.T) {
	httpClient := &http.Client{Transport: roundTripFunc(func(_ *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusServiceUnavailable,
			Status:     "503 Service Unavailable",
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader("unavailable")),
		}, nil
	})}
	client := NewHTTPClient("http://docker", "1.53", httpClient)
	if _, err := client.Version(context.Background()); err == nil {
		t.Fatal("Version() returned nil error")
	}
}

// The probe never starts the container, stats the path through the archive
// endpoint, and removes the container whatever the answer was.
func TestImageHasFileStatsAnUnstartedContainerAndRemovesIt(t *testing.T) {
	for name, stat := range map[string]int{"present": http.StatusOK, "absent": http.StatusNotFound} {
		t.Run(name, func(t *testing.T) {
			var calls []string
			httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
				calls = append(calls, request.Method+" "+request.URL.Path)
				respond := func(status int, body string) (*http.Response, error) {
					return &http.Response{
						StatusCode: status,
						Status:     http.StatusText(status),
						Header:     make(http.Header),
						Body:       io.NopCloser(strings.NewReader(body)),
					}, nil
				}
				switch {
				case request.Method == http.MethodPost && request.URL.Path == "/v1.53/containers/create":
					body, _ := io.ReadAll(request.Body)
					if !strings.Contains(string(body), `"Image":"redroid/redroid@sha256:abc"`) ||
						!strings.Contains(string(body), `"NetworkDisabled":true`) {
						t.Fatalf("create body = %s", body)
					}
					return respond(http.StatusCreated, `{"Id":"probe1"}`)
				case request.Method == http.MethodHead && request.URL.Path == "/v1.53/containers/probe1/archive":
					if got := request.URL.Query().Get("path"); got != "/system/lib64/libndk_translation.so" {
						t.Fatalf("path = %q", got)
					}
					return respond(stat, "")
				case request.Method == http.MethodDelete && request.URL.Path == "/v1.53/containers/probe1":
					if request.URL.Query().Get("force") != "true" {
						t.Fatalf("delete query = %s", request.URL.RawQuery)
					}
					return respond(http.StatusNoContent, "")
				}
				t.Fatalf("unexpected %s %s", request.Method, request.URL.Path)
				return nil, nil
			})}
			client := NewHTTPClient("http://docker", "1.53", httpClient)
			got, err := client.ImageHasFile(
				context.Background(),
				"redroid/redroid@sha256:abc",
				"/system/lib64/libndk_translation.so",
			)
			if err != nil {
				t.Fatalf("ImageHasFile() error = %v", err)
			}
			if got != (stat == http.StatusOK) {
				t.Fatalf("ImageHasFile() = %v", got)
			}
			for _, call := range calls {
				if strings.Contains(call, "/start") {
					t.Fatalf("probe started the container: %v", calls)
				}
			}
			if len(calls) != 3 || calls[2] != "DELETE /v1.53/containers/probe1" {
				t.Fatalf("calls = %v", calls)
			}
		})
	}
}

// Any other status is a failure to answer, not "absent".
func TestImageHasFileReportsAnUnexpectedStatus(t *testing.T) {
	deleted := false
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		status, body := http.StatusInternalServerError, ""
		switch request.Method {
		case http.MethodPost:
			status, body = http.StatusCreated, `{"Id":"probe2"}`
		case http.MethodDelete:
			deleted = true
			status = http.StatusNoContent
		}
		return &http.Response{
			StatusCode: status,
			Status:     http.StatusText(status),
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader(body)),
		}, nil
	})}
	client := NewHTTPClient("http://docker", "1.53", httpClient)
	if _, err := client.ImageHasFile(context.Background(), "img@sha256:x", "/f"); err == nil {
		t.Fatal("expected an error")
	}
	if !deleted {
		t.Fatal("the probe container was left behind")
	}
}

func TestReadImageFileExtractsOneFileAndRemovesTheProbe(t *testing.T) {
	archive := func(body string) string {
		var buffer bytes.Buffer
		writer := tar.NewWriter(&buffer)
		_ = writer.WriteHeader(&tar.Header{Name: "gralloc.gbm.so", Mode: 0o644, Size: int64(len(body)), Typeflag: tar.TypeReg})
		_, _ = writer.Write([]byte(body))
		_ = writer.Close()
		return buffer.String()
	}
	for name, test := range map[string]struct {
		status int
		body   string
		limit  int64
		want   string
		err    string
	}{
		"present":   {status: http.StatusOK, body: archive("library"), limit: 64, want: "library"},
		"absent":    {status: http.StatusNotFound, limit: 64, err: "file not found in image"},
		"too large": {status: http.StatusOK, body: archive("library"), limit: 3, err: "over the 3 limit"},
	} {
		t.Run(name, func(t *testing.T) {
			deleted := false
			httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
				respond := func(status int, body string) (*http.Response, error) {
					return &http.Response{
						StatusCode: status,
						Status:     http.StatusText(status),
						Header:     make(http.Header),
						Body:       io.NopCloser(strings.NewReader(body)),
					}, nil
				}
				switch {
				case request.Method == http.MethodPost && request.URL.Path == "/v1.53/containers/create":
					return respond(http.StatusCreated, `{"Id":"probe1"}`)
				case request.Method == http.MethodGet && request.URL.Path == "/v1.53/containers/probe1/archive":
					if got := request.URL.Query().Get("path"); got != "/vendor/lib64/hw/gralloc.gbm.so" {
						t.Fatalf("path = %q", got)
					}
					return respond(test.status, test.body)
				case request.Method == http.MethodDelete && request.URL.Path == "/v1.53/containers/probe1":
					deleted = true
					return respond(http.StatusNoContent, "")
				}
				t.Fatalf("unexpected %s %s", request.Method, request.URL.Path)
				return nil, nil
			})}
			client := NewHTTPClient("http://docker", "1.53", httpClient)
			got, err := client.ReadImageFile(
				context.Background(),
				"redroid/redroid@sha256:abc",
				"/vendor/lib64/hw/gralloc.gbm.so",
				test.limit,
			)
			if test.err != "" {
				if err == nil || !strings.Contains(err.Error(), test.err) {
					t.Fatalf("ReadImageFile() error = %v, want %q", err, test.err)
				}
			} else if err != nil || string(got) != test.want {
				t.Fatalf("ReadImageFile() = %q, %v", got, err)
			}
			if name == "absent" && !errors.Is(err, ErrImageFileNotFound) {
				t.Fatalf("absent error = %v", err)
			}
			if !deleted {
				t.Fatal("probe container was not removed")
			}
		})
	}
}
