package docker

import (
	"archive/tar"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type Client struct {
	httpClient *http.Client
	baseURL    string
	apiVersion string
}

type Version struct {
	Version    string `json:"Version"`
	APIVersion string `json:"ApiVersion"`
	OS         string `json:"Os"`
	Arch       string `json:"Arch"`
}

type ContainerSummary struct {
	ID      string            `json:"Id"`
	Names   []string          `json:"Names"`
	Image   string            `json:"Image"`
	ImageID string            `json:"ImageID"`
	Created int64             `json:"Created"`
	Ports   []Port            `json:"Ports"`
	Labels  map[string]string `json:"Labels"`
	State   string            `json:"State"`
	Status  string            `json:"Status"`
	Mounts  []Mount           `json:"Mounts"`
}

type ImageSummary struct {
	ID           string            `json:"Id"`
	RepoTags     []string          `json:"RepoTags"`
	RepoDigests  []string          `json:"RepoDigests"`
	Created      int64             `json:"Created"`
	Size         int64             `json:"Size"`
	Architecture string            `json:"Architecture"`
	OS           string            `json:"Os"`
	Labels       map[string]string `json:"Labels"`
}

type PullProgress struct {
	ID      string
	Status  string
	Current int64
	Total   int64
}

type PullProgressFunc func(PullProgress)

type Port struct {
	IP          string `json:"IP"`
	PrivatePort uint16 `json:"PrivatePort"`
	PublicPort  uint16 `json:"PublicPort"`
	Type        string `json:"Type"`
}

type Mount struct {
	Type        string `json:"Type"`
	Source      string `json:"Source"`
	Destination string `json:"Destination"`
	Mode        string `json:"Mode"`
	RW          bool   `json:"RW"`
}

func NewUnixClient(socketPath, apiVersion string) *Client {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var dialer net.Dialer
			return dialer.DialContext(ctx, "unix", socketPath)
		},
	}
	return &Client{
		httpClient: &http.Client{Transport: transport},
		baseURL:    "http://docker",
		apiVersion: apiVersion,
	}
}

func NewHTTPClient(baseURL, apiVersion string, httpClient *http.Client) *Client {
	return &Client{
		httpClient: httpClient,
		baseURL:    strings.TrimRight(baseURL, "/"),
		apiVersion: apiVersion,
	}
}

func (c *Client) Version(ctx context.Context) (Version, error) {
	var version Version
	if err := c.getJSON(ctx, "/version", &version); err != nil {
		return Version{}, err
	}
	return version, nil
}

func (c *Client) ListContainers(ctx context.Context, all bool) ([]ContainerSummary, error) {
	query := url.Values{}
	query.Set("all", fmt.Sprintf("%t", all))
	path := fmt.Sprintf("/v%s/containers/json?%s", c.apiVersion, query.Encode())

	var containers []ContainerSummary
	if err := c.getJSON(ctx, path, &containers); err != nil {
		return nil, err
	}
	return containers, nil
}

func (c *Client) ListImages(ctx context.Context, all bool) ([]ImageSummary, error) {
	query := url.Values{}
	query.Set("all", fmt.Sprintf("%t", all))
	path := fmt.Sprintf("/v%s/images/json?%s", c.apiVersion, query.Encode())

	var images []ImageSummary
	if err := c.getJSON(ctx, path, &images); err != nil {
		return nil, err
	}
	for index := range images {
		if images[index].Architecture != "" && images[index].OS != "" {
			continue
		}
		reference := images[index].ID
		if reference == "" && len(images[index].RepoTags) != 0 {
			reference = images[index].RepoTags[0]
		}
		if reference == "" {
			continue
		}
		var detail imageInspectSummary
		if err := c.getJSON(
			ctx,
			fmt.Sprintf("/v%s/images/%s/json", c.apiVersion, url.PathEscape(reference)),
			&detail,
		); err != nil {
			// A dangling or concurrently removed image should not make the
			// read-only discovery endpoint fail for all other candidates.
			continue
		}
		if len(images[index].RepoTags) == 0 {
			images[index].RepoTags = detail.RepoTags
		}
		if len(images[index].RepoDigests) == 0 {
			images[index].RepoDigests = detail.RepoDigests
		}
		if images[index].Architecture == "" {
			images[index].Architecture = detail.Architecture
		}
		if images[index].OS == "" {
			images[index].OS = detail.OS
		}
	}
	return images, nil
}

func (c *Client) PullImage(
	ctx context.Context,
	repository string,
	tag string,
	platform string,
) error {
	return c.PullImageWithProgress(ctx, repository, tag, platform, nil)
}

func (c *Client) RemoveImage(ctx context.Context, reference string) error {
	query := url.Values{}
	query.Set("force", "false")
	query.Set("noprune", "false")
	path := fmt.Sprintf(
		"/v%s/images/%s?%s",
		c.apiVersion,
		url.PathEscape(reference),
		query.Encode(),
	)
	request, err := http.NewRequestWithContext(
		ctx,
		http.MethodDelete,
		c.baseURL+path,
		http.NoBody,
	)
	if err != nil {
		return fmt.Errorf("build Docker image delete request: %w", err)
	}
	response, err := c.httpClient.Do(request)
	if err != nil {
		return fmt.Errorf("Docker image delete %s: %w", reference, err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		return fmt.Errorf(
			"Docker image delete returned %s: %s",
			response.Status,
			strings.TrimSpace(string(body)),
		)
	}
	return nil
}

func (c *Client) PullImageWithProgress(
	ctx context.Context,
	repository string,
	tag string,
	platform string,
	onProgress PullProgressFunc,
) error {
	query := url.Values{}
	query.Set("fromImage", repository)
	query.Set("tag", tag)
	if platform != "" {
		query.Set("platform", platform)
	}
	path := fmt.Sprintf("/v%s/images/create?%s", c.apiVersion, query.Encode())
	request, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		c.baseURL+path,
		http.NoBody,
	)
	if err != nil {
		return fmt.Errorf("build Docker image pull request: %w", err)
	}
	request.Header.Set(
		"X-Registry-Auth",
		base64.RawURLEncoding.EncodeToString([]byte("{}")),
	)
	response, err := c.httpClient.Do(request)
	if err != nil {
		return fmt.Errorf("Docker image pull %s:%s: %w", repository, tag, err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		return fmt.Errorf(
			"Docker image pull returned %s: %s",
			response.Status,
			strings.TrimSpace(string(body)),
		)
	}
	decoder := json.NewDecoder(response.Body)
	for {
		var progress struct {
			ID             string `json:"id"`
			Status         string `json:"status"`
			Progress       string `json:"progress"`
			ProgressDetail struct {
				Current int64 `json:"current"`
				Total   int64 `json:"total"`
			} `json:"progressDetail"`
			Error       string `json:"error"`
			ErrorDetail struct {
				Message string `json:"message"`
			} `json:"errorDetail"`
		}
		if err := decoder.Decode(&progress); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return fmt.Errorf("decode Docker image pull progress: %w", err)
		}
		if onProgress != nil {
			onProgress(PullProgress{
				ID:      progress.ID,
				Status:  progress.Status,
				Current: progress.ProgressDetail.Current,
				Total:   progress.ProgressDetail.Total,
			})
		}
		message := strings.TrimSpace(progress.ErrorDetail.Message)
		if message == "" {
			message = strings.TrimSpace(progress.Error)
		}
		if message != "" {
			return fmt.Errorf("Docker image pull failed: %s", message)
		}
	}
}

// BuildStep is one line of a build's output. The classic builder narrates step
// by step; there is no byte count to report, so progress is the narration.
type BuildStep struct {
	Stream string
	Error  string
}

type BuildProgressFunc func(BuildStep)

type BuildRequest struct {
	// Tag is the full reference the result is tagged with.
	Tag string
	// Dockerfile is the path of the Dockerfile inside Context.
	Dockerfile string
	// BuildArgs are passed to the builder; BASE is the digest-pinned parent.
	BuildArgs map[string]string
	// Context is a tar stream of the build context.
	Context io.Reader
}

// BuildImage runs a build on the daemon and streams its output.
//
// version=1 selects the classic builder on purpose. BuildKit resolves a
// digest-pinned FROM against the registry even when that exact image is in the
// local store, and this host builds from images that were pulled ahead of time
// - some of which, like the identity layer a GMS build sits on, exist in no
// registry at all. See third_party/redroid/Dockerfile, which states the same
// contract, and the matching choice in build.sh.
func (c *Client) BuildImage(
	ctx context.Context,
	request BuildRequest,
	onProgress BuildProgressFunc,
) error {
	args, err := json.Marshal(request.BuildArgs)
	if err != nil {
		return fmt.Errorf("encode build args: %w", err)
	}
	query := url.Values{}
	query.Set("t", request.Tag)
	query.Set("dockerfile", request.Dockerfile)
	query.Set("buildargs", string(args))
	query.Set("version", "1")
	query.Set("rm", "1")
	query.Set("forcerm", "1")
	// The classic builder's COPY cache key ignores mtime, so a cached layer can
	// carry metadata the context no longer has: a rebuild after the imagebuild
	// mtime fix reused the 1970-stamped GMS layers and produced the broken image
	// again, byte for byte. Builds are rare and the payload is downloaded anyway.
	query.Set("nocache", "1")
	// Nothing is fetched: the base is local, and a pull attempt on this host is
	// a timeout rather than a refusal.
	query.Set("pull", "0")
	path := fmt.Sprintf("/v%s/build?%s", c.apiVersion, query.Encode())
	httpRequest, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		c.baseURL+path,
		request.Context,
	)
	if err != nil {
		return fmt.Errorf("build Docker image build request: %w", err)
	}
	httpRequest.Header.Set("Content-Type", "application/x-tar")
	response, err := c.httpClient.Do(httpRequest)
	if err != nil {
		return fmt.Errorf("Docker image build %s: %w", request.Tag, err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		return fmt.Errorf(
			"Docker image build returned %s: %s",
			response.Status,
			strings.TrimSpace(string(body)),
		)
	}
	// The daemon answers 200 and then reports failures inside the stream, so a
	// build that "succeeded" at the HTTP layer still has to be read to the end.
	decoder := json.NewDecoder(response.Body)
	for {
		var message struct {
			Stream      string `json:"stream"`
			Error       string `json:"error"`
			ErrorDetail struct {
				Message string `json:"message"`
			} `json:"errorDetail"`
		}
		if err := decoder.Decode(&message); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return fmt.Errorf("decode Docker image build output: %w", err)
		}
		detail := strings.TrimSpace(message.ErrorDetail.Message)
		if detail == "" {
			detail = strings.TrimSpace(message.Error)
		}
		if onProgress != nil {
			onProgress(BuildStep{
				Stream: strings.TrimRight(message.Stream, "\n"),
				Error:  detail,
			})
		}
		if detail != "" {
			return fmt.Errorf("Docker image build failed: %s", detail)
		}
	}
}

// InspectImage returns what the daemon knows about one local image. The build
// path needs the RepoDigest it produced: the catalog pins images by digest, and
// a locally built image only has one because this host keeps its images in the
// containerd store.
func (c *Client) InspectImage(
	ctx context.Context,
	reference string,
) (ImageSummary, error) {
	var summary imageInspectSummary
	path := fmt.Sprintf(
		"/v%s/images/%s/json",
		c.apiVersion,
		url.PathEscape(reference),
	)
	if err := c.getJSON(ctx, path, &summary); err != nil {
		return ImageSummary{}, err
	}
	return ImageSummary{
		RepoTags:     summary.RepoTags,
		RepoDigests:  summary.RepoDigests,
		Architecture: summary.Architecture,
		OS:           summary.OS,
	}, nil
}

// ImageHasFile reports whether path exists inside image, without running it.
func (c *Client) ImageHasFile(
	ctx context.Context,
	image string,
	path string,
) (bool, error) {
	var found bool
	err := c.withProbeContainer(ctx, image, func(id string) error {
		response, err := c.archive(ctx, http.MethodHead, id, path)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		switch {
		case response.StatusCode == http.StatusOK:
			found = true
			return nil
		case response.StatusCode == http.StatusNotFound:
			return nil
		default:
			return fmt.Errorf(
				"Docker archive stat %s returned %s", path, response.Status,
			)
		}
	})
	return found, err
}

// ErrImageFileNotFound is ReadImageFile's answer for a path the image lacks.
var ErrImageFileNotFound = errors.New("file not found in image")

// ReadImageFile returns the content of one regular file inside image, without
// running it, refusing anything larger than limit bytes. The archive endpoint
// answers with a tar stream holding that one entry.
func (c *Client) ReadImageFile(
	ctx context.Context,
	image string,
	path string,
	limit int64,
) ([]byte, error) {
	var content []byte
	err := c.withProbeContainer(ctx, image, func(id string) error {
		response, err := c.archive(ctx, http.MethodGet, id, path)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		switch {
		case response.StatusCode == http.StatusNotFound:
			return fmt.Errorf("%w: %s", ErrImageFileNotFound, path)
		case response.StatusCode != http.StatusOK:
			return fmt.Errorf("Docker archive %s returned %s", path, response.Status)
		}
		archive := tar.NewReader(response.Body)
		header, err := archive.Next()
		if err != nil {
			return fmt.Errorf("read Docker archive of %s: %w", path, err)
		}
		if header.Typeflag != tar.TypeReg {
			return fmt.Errorf("%s in %s is not a regular file", path, image)
		}
		if header.Size > limit {
			return fmt.Errorf("%s in %s is %d bytes, over the %d limit", path, image, header.Size, limit)
		}
		content, err = io.ReadAll(io.LimitReader(archive, limit+1))
		if err != nil {
			return fmt.Errorf("read %s from Docker archive: %w", path, err)
		}
		if int64(len(content)) != header.Size {
			return fmt.Errorf("%s from Docker archive is truncated", path)
		}
		return nil
	})
	return content, err
}

// withProbeContainer runs look against a container created from image and
// never started, then removes it.
//
// That is the only way to look inside an image through the Engine API;
// starting it would boot Android. The container carries no network and a
// label of its own, so nothing that reconciles instance containers can mistake
// it for one.
func (c *Client) withProbeContainer(
	ctx context.Context,
	image string,
	look func(id string) error,
) error {
	var created struct {
		ID string `json:"Id"`
	}
	if _, err := c.doJSON(
		ctx,
		http.MethodPost,
		fmt.Sprintf("/v%s/containers/create", c.apiVersion),
		map[string]any{
			"Image": image,
			// Never executed; it only spares create from depending on the
			// image declaring an entrypoint.
			"Cmd":             []string{"/probe"},
			"NetworkDisabled": true,
			"Labels":          map[string]string{"redroid-cloud.probe": "image-file"},
			"HostConfig":      map[string]any{"NetworkMode": "none"},
		},
		&created,
	); err != nil {
		return fmt.Errorf("create probe container for %s: %w", image, err)
	}
	if created.ID == "" {
		return fmt.Errorf("create probe container for %s: no id returned", image)
	}
	defer func() {
		// Cleanup outlives the caller's context: a canceled request must not
		// leave a created container behind.
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		query := url.Values{}
		query.Set("force", "true")
		query.Set("v", "true")
		_, _ = c.doJSON(
			cleanupCtx,
			http.MethodDelete,
			fmt.Sprintf(
				"/v%s/containers/%s?%s",
				c.apiVersion, url.PathEscape(created.ID), query.Encode(),
			),
			nil,
			nil,
		)
	}()
	return look(created.ID)
}

func (c *Client) archive(
	ctx context.Context,
	method string,
	id string,
	path string,
) (*http.Response, error) {
	query := url.Values{}
	query.Set("path", path)
	request, err := http.NewRequestWithContext(
		ctx,
		method,
		fmt.Sprintf(
			"%s/v%s/containers/%s/archive?%s",
			c.baseURL, c.apiVersion, url.PathEscape(id), query.Encode(),
		),
		http.NoBody,
	)
	if err != nil {
		return nil, fmt.Errorf("build Docker archive request: %w", err)
	}
	response, err := c.httpClient.Do(request)
	if err != nil {
		return nil, fmt.Errorf("Docker archive %s: %w", path, err)
	}
	return response, nil
}

type imageInspectSummary struct {
	RepoTags     []string `json:"RepoTags"`
	RepoDigests  []string `json:"RepoDigests"`
	Architecture string   `json:"Architecture"`
	OS           string   `json:"Os"`
}

func (c *Client) getJSON(ctx context.Context, path string, target any) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return fmt.Errorf("build Docker request: %w", err)
	}
	response, err := c.httpClient.Do(request)
	if err != nil {
		return fmt.Errorf("Docker GET %s: %w", path, err)
	}
	defer response.Body.Close()

	if response.StatusCode < 200 || response.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		return fmt.Errorf(
			"Docker GET %s returned %s: %s",
			path,
			response.Status,
			strings.TrimSpace(string(body)),
		)
	}
	if err := json.NewDecoder(response.Body).Decode(target); err != nil {
		return fmt.Errorf("decode Docker GET %s: %w", path, err)
	}
	return nil
}
