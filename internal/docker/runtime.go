package docker

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

const (
	ManagedLabel       = "io.redroid-controller.managed"
	InstanceIDLabel    = "io.redroid-controller.instance-id"
	ImageIDLabel       = "io.redroid-controller.image-id"
	SchemaVersionLabel = "io.redroid-controller.schema-version"
)

var (
	ErrRuntimeNotFound    = errors.New("Docker resource not found")
	ErrRuntimeConflict    = errors.New("Docker resource conflict")
	ErrRuntimeOwnership   = errors.New("Docker ownership validation failed")
	ErrRuntimeUnavailable = errors.New("Docker runtime unavailable")
	ErrRuntimeRejected    = errors.New("Docker request rejected")
	ErrInvalidRuntimeSpec = errors.New("invalid Docker runtime spec")

	runtimeIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	digestPattern    = regexp.MustCompile(
		`^[a-z0-9][a-z0-9._/:-]*@sha256:[a-f0-9]{64}$`,
	)
)

type RuntimePolicy struct {
	DataRoot      string
	ADBPortMin    int
	ADBPortMax    int
	GPURenderNode string
	Network       domain.InstanceNetworkPolicy
}

type BootProfile struct {
	Width   int
	Height  int
	DPI     int
	FPS     int
	GPUMode string
}

type ContainerSpec struct {
	InstanceID      string
	LogicalSerial   string
	ImageID         string
	ImageDigest     string
	DataPath        string
	ADBPort         int
	ContainerIP     string
	CPUMillicores   int64
	MemoryBytes     int64
	MemorySwapBytes int64
	PidsLimit       int64
	Boot            BootProfile
	// Device is the optional device profile. Nil keeps reDroid's own identity,
	// which is what every instance created before this existed still has, so
	// leaving it unset has to remain byte-for-byte the old behaviour.
	Device *DeviceSpec
}

// DeviceSpec pairs the shared machine template with the per-instance
// identifiers derived for this one instance.
type DeviceSpec struct {
	Profile  domain.DeviceProfileSpec
	Identity domain.InstanceIdentity
}

type OwnedContainerRef struct {
	ID         string
	InstanceID string
}

type CreateResult struct {
	ContainerID string
	Created     bool
}

type Runtime struct {
	client *Client
	policy RuntimePolicy
}

type createContainerRequest struct {
	Image        string              `json:"Image"`
	Cmd          []string            `json:"Cmd"`
	Labels       map[string]string   `json:"Labels"`
	ExposedPorts map[string]struct{} `json:"ExposedPorts"`
	Healthcheck  healthConfig        `json:"Healthcheck"`
	StopTimeout  int                 `json:"StopTimeout"`
	HostConfig   createHostConfig    `json:"HostConfig"`
	Networking   networkingConfig    `json:"NetworkingConfig"`
}

// networkingConfig pins the container to its allocated address on the managed
// bridge. Docker's default bridge cannot do this - it rejects a user supplied
// address - which is why instances live on their own network now.
type networkingConfig struct {
	EndpointsConfig map[string]endpointConfig `json:"EndpointsConfig"`
}

type endpointConfig struct {
	IPAMConfig endpointIPAMConfig `json:"IPAMConfig"`
	// MacAddress belongs on the endpoint rather than on Config since API 1.44;
	// the host runs 1.53 with a 1.44 minimum.
	MacAddress string `json:"MacAddress,omitempty"`
}

type endpointIPAMConfig struct {
	IPv4Address string `json:"IPv4Address"`
}

type createHostConfig struct {
	NetworkMode   string                   `json:"NetworkMode"`
	Binds         []string                 `json:"Binds"`
	PortBindings  map[string][]portBinding `json:"PortBindings"`
	Privileged    bool                     `json:"Privileged"`
	NanoCPUs      int64                    `json:"NanoCpus"`
	Memory        int64                    `json:"Memory"`
	MemorySwap    int64                    `json:"MemorySwap"`
	PidsLimit     int64                    `json:"PidsLimit"`
	Devices       []deviceMapping          `json:"Devices,omitempty"`
	RestartPolicy restartPolicy            `json:"RestartPolicy"`
	LogConfig     logConfig                `json:"LogConfig"`
}

type deviceMapping struct {
	PathOnHost        string `json:"PathOnHost"`
	PathInContainer   string `json:"PathInContainer"`
	CgroupPermissions string `json:"CgroupPermissions"`
}

type portBinding struct {
	HostIP   string `json:"HostIp"`
	HostPort string `json:"HostPort"`
}

type restartPolicy struct {
	Name              string `json:"Name"`
	MaximumRetryCount int    `json:"MaximumRetryCount"`
}

type logConfig struct {
	Type   string            `json:"Type"`
	Config map[string]string `json:"Config"`
}

type healthConfig struct {
	Test        []string `json:"Test"`
	Interval    int64    `json:"Interval"`
	Timeout     int64    `json:"Timeout"`
	Retries     int      `json:"Retries"`
	StartPeriod int64    `json:"StartPeriod"`
}

type createContainerResponse struct {
	ID       string   `json:"Id"`
	Warnings []string `json:"Warnings"`
}

type ContainerInspect struct {
	ID    string `json:"Id"`
	Name  string `json:"Name"`
	State struct {
		Status  string `json:"Status"`
		Running bool   `json:"Running"`
	} `json:"State"`
	Config struct {
		Image       string            `json:"Image"`
		Cmd         []string          `json:"Cmd"`
		Labels      map[string]string `json:"Labels"`
		Healthcheck healthConfig      `json:"Healthcheck"`
		StopTimeout int               `json:"StopTimeout"`
	} `json:"Config"`
	HostConfig struct {
		Binds         []string      `json:"Binds"`
		Privileged    bool          `json:"Privileged"`
		NanoCPUs      int64         `json:"NanoCpus"`
		Memory        int64         `json:"Memory"`
		MemorySwap    int64         `json:"MemorySwap"`
		PidsLimit     int64         `json:"PidsLimit"`
		RestartPolicy restartPolicy `json:"RestartPolicy"`
		LogConfig     logConfig     `json:"LogConfig"`
	} `json:"HostConfig"`
	NetworkSettings struct {
		Ports map[string][]portBinding `json:"Ports"`
	} `json:"NetworkSettings"`
}

func NewRuntime(client *Client, policy RuntimePolicy) (*Runtime, error) {
	if client == nil {
		return nil, fmt.Errorf("%w: client is required", ErrInvalidRuntimeSpec)
	}
	cleanRoot := filepath.Clean(policy.DataRoot)
	if !filepath.IsAbs(cleanRoot) || cleanRoot == string(filepath.Separator) {
		return nil, fmt.Errorf("%w: data root is unsafe", ErrInvalidRuntimeSpec)
	}
	if policy.ADBPortMin < 1024 ||
		policy.ADBPortMax > 65535 ||
		policy.ADBPortMin > policy.ADBPortMax {
		return nil, fmt.Errorf("%w: ADB port policy is invalid", ErrInvalidRuntimeSpec)
	}
	if policy.GPURenderNode != "" {
		cleanNode := filepath.Clean(policy.GPURenderNode)
		if !filepath.IsAbs(cleanNode) ||
			filepath.Dir(cleanNode) != "/dev/dri" ||
			!strings.HasPrefix(filepath.Base(cleanNode), "renderD") {
			return nil, fmt.Errorf(
				"%w: GPU render node is unsafe",
				ErrInvalidRuntimeSpec,
			)
		}
		policy.GPURenderNode = cleanNode
	}
	policy.DataRoot = cleanRoot
	return &Runtime{client: client, policy: policy}, nil
}

func (r *Runtime) CreateContainer(
	ctx context.Context,
	spec ContainerSpec,
) (CreateResult, error) {
	requestBody, name, err := r.buildCreateRequest(spec)
	if err != nil {
		return CreateResult{}, err
	}
	path := "/v" + r.client.apiVersion + "/containers/create?" +
		url.Values{"name": []string{name}}.Encode()
	var response createContainerResponse
	status, err := r.client.doJSON(
		ctx,
		http.MethodPost,
		path,
		requestBody,
		&response,
	)
	if err == nil {
		if response.ID == "" {
			return CreateResult{}, fmt.Errorf(
				"%w: Docker create returned an empty ID",
				ErrRuntimeRejected,
			)
		}
		return CreateResult{ContainerID: response.ID, Created: true}, nil
	}
	if status != http.StatusConflict {
		return CreateResult{}, err
	}

	existing, inspectErr := r.InspectContainer(ctx, name)
	if inspectErr != nil {
		return CreateResult{}, fmt.Errorf(
			"%w: create conflict could not be inspected: %w",
			ErrRuntimeConflict,
			inspectErr,
		)
	}
	if ownershipErr := validateOwnership(existing, spec.InstanceID); ownershipErr != nil {
		return CreateResult{}, ownershipErr
	}
	if !matchesCreateSpec(existing, requestBody, name) {
		return CreateResult{}, fmt.Errorf(
			"%w: existing owned container does not match requested template",
			ErrRuntimeConflict,
		)
	}
	return CreateResult{ContainerID: existing.ID, Created: false}, nil
}

func (r *Runtime) InspectContainer(
	ctx context.Context,
	idOrName string,
) (ContainerInspect, error) {
	if strings.TrimSpace(idOrName) == "" {
		return ContainerInspect{}, fmt.Errorf(
			"%w: container identifier is empty",
			ErrInvalidRuntimeSpec,
		)
	}
	path := "/v" + r.client.apiVersion + "/containers/" +
		url.PathEscape(idOrName) + "/json"
	var inspect ContainerInspect
	if _, err := r.client.doJSON(
		ctx,
		http.MethodGet,
		path,
		nil,
		&inspect,
	); err != nil {
		return ContainerInspect{}, err
	}
	return inspect, nil
}

func (r *Runtime) StartContainer(
	ctx context.Context,
	ref OwnedContainerRef,
) error {
	if _, err := r.inspectOwned(ctx, ref); err != nil {
		return err
	}
	path := "/v" + r.client.apiVersion + "/containers/" +
		url.PathEscape(ref.ID) + "/start"
	status, err := r.client.doJSON(ctx, http.MethodPost, path, nil, nil)
	if status == http.StatusNotModified {
		return nil
	}
	return err
}

// ExecSpec is a one-shot command run as root inside an owned container.
type ExecSpec struct {
	Cmd []string
	Env []string
}

type ExecResult struct {
	ExitCode int
	Output   string
}

const execOutputLimit = 64 * 1024

// ExecInContainer runs spec in the container and waits for it: create the
// exec, start it attached (non-TTY, so output is Docker's multiplexed stream)
// and read its exit code. Used for the post-start adb_keys refresh.
func (r *Runtime) ExecInContainer(
	ctx context.Context,
	ref OwnedContainerRef,
	spec ExecSpec,
) (ExecResult, error) {
	if len(spec.Cmd) == 0 {
		return ExecResult{}, fmt.Errorf("%w: exec command is empty", ErrInvalidRuntimeSpec)
	}
	if _, err := r.inspectOwned(ctx, ref); err != nil {
		return ExecResult{}, err
	}
	var created struct {
		ID string `json:"Id"`
	}
	createPath := "/v" + r.client.apiVersion + "/containers/" +
		url.PathEscape(ref.ID) + "/exec"
	if _, err := r.client.doJSON(ctx, http.MethodPost, createPath, map[string]any{
		"AttachStdout": true,
		"AttachStderr": true,
		"Cmd":          spec.Cmd,
		"Env":          spec.Env,
		// Numeric: Android images have no /etc/passwd, so Docker cannot
		// resolve "root" ("unable to find user root", seen on LAN).
		"User": "0",
	}, &created); err != nil {
		return ExecResult{}, err
	}
	if created.ID == "" {
		return ExecResult{}, fmt.Errorf("%w: Docker returned no exec id", ErrRuntimeRejected)
	}
	execPath := "/v" + r.client.apiVersion + "/exec/" + url.PathEscape(created.ID)
	raw, err := r.client.doRaw(ctx, http.MethodPost, execPath+"/start", map[string]any{
		"Detach": false,
		"Tty":    false,
	})
	if err != nil {
		return ExecResult{}, err
	}
	var inspected struct {
		ExitCode int  `json:"ExitCode"`
		Running  bool `json:"Running"`
	}
	if _, err := r.client.doJSON(ctx, http.MethodGet, execPath+"/json", nil, &inspected); err != nil {
		return ExecResult{}, err
	}
	if inspected.Running {
		return ExecResult{}, fmt.Errorf("%w: exec still running after its stream closed", ErrRuntimeUnavailable)
	}
	return ExecResult{ExitCode: inspected.ExitCode, Output: demuxDockerStream(raw)}, nil
}

// demuxDockerStream joins the payloads of Docker's stdout/stderr frames
// (8-byte header: stream, 3 zero bytes, big-endian length). A body that is not
// framed is returned as is.
func demuxDockerStream(raw []byte) string {
	var out bytes.Buffer
	rest := raw
	for len(rest) >= 8 {
		if rest[0] > 2 || rest[1] != 0 || rest[2] != 0 || rest[3] != 0 {
			return string(raw)
		}
		size := int(binary.BigEndian.Uint32(rest[4:8]))
		if size > len(rest)-8 {
			return string(raw)
		}
		out.Write(rest[8 : 8+size])
		rest = rest[8+size:]
	}
	if len(rest) != 0 {
		return string(raw)
	}
	return out.String()
}

func (r *Runtime) StopContainer(
	ctx context.Context,
	ref OwnedContainerRef,
	timeout time.Duration,
) error {
	if timeout <= 0 || timeout%time.Second != 0 {
		return fmt.Errorf(
			"%w: stop timeout must be positive whole seconds",
			ErrInvalidRuntimeSpec,
		)
	}
	if _, err := r.inspectOwned(ctx, ref); err != nil {
		if errors.Is(err, ErrRuntimeNotFound) {
			return nil
		}
		return err
	}
	query := url.Values{"t": []string{strconv.Itoa(int(timeout / time.Second))}}
	path := "/v" + r.client.apiVersion + "/containers/" +
		url.PathEscape(ref.ID) + "/stop?" + query.Encode()
	status, err := r.client.doJSON(ctx, http.MethodPost, path, nil, nil)
	if status == http.StatusNotModified {
		return nil
	}
	return err
}

func (r *Runtime) RemoveContainer(
	ctx context.Context,
	ref OwnedContainerRef,
) error {
	if _, err := r.inspectOwned(ctx, ref); err != nil {
		if errors.Is(err, ErrRuntimeNotFound) {
			return nil
		}
		return err
	}
	path := "/v" + r.client.apiVersion + "/containers/" +
		url.PathEscape(ref.ID) + "?" +
		url.Values{"force": []string{"false"}, "v": []string{"false"}}.Encode()
	status, err := r.client.doJSON(ctx, http.MethodDelete, path, nil, nil)
	if status == http.StatusNotFound {
		return nil
	}
	return err
}

func (r *Runtime) inspectOwned(
	ctx context.Context,
	ref OwnedContainerRef,
) (ContainerInspect, error) {
	if strings.TrimSpace(ref.ID) == "" || !runtimeIDPattern.MatchString(ref.InstanceID) {
		return ContainerInspect{}, fmt.Errorf(
			"%w: owned container reference is invalid",
			ErrInvalidRuntimeSpec,
		)
	}
	inspect, err := r.InspectContainer(ctx, ref.ID)
	if err != nil {
		return ContainerInspect{}, err
	}
	if err := validateOwnership(inspect, ref.InstanceID); err != nil {
		return ContainerInspect{}, err
	}
	return inspect, nil
}

func (r *Runtime) buildCreateRequest(
	spec ContainerSpec,
) (createContainerRequest, string, error) {
	if !runtimeIDPattern.MatchString(spec.InstanceID) ||
		!runtimeIDPattern.MatchString(spec.LogicalSerial) ||
		!domain.ValidIdentifier(spec.ImageID) {
		return createContainerRequest{}, "", fmt.Errorf(
			"%w: identity is invalid",
			ErrInvalidRuntimeSpec,
		)
	}
	if !digestPattern.MatchString(spec.ImageDigest) {
		return createContainerRequest{}, "", fmt.Errorf(
			"%w: image must be pinned by sha256 digest",
			ErrInvalidRuntimeSpec,
		)
	}
	expectedPath, err := domain.DataPath(r.policy.DataRoot, spec.InstanceID)
	if err != nil || filepath.Clean(spec.DataPath) != expectedPath {
		return createContainerRequest{}, "", fmt.Errorf(
			"%w: data path does not match allocated instance path",
			ErrInvalidRuntimeSpec,
		)
	}
	if spec.ADBPort < r.policy.ADBPortMin || spec.ADBPort > r.policy.ADBPortMax {
		return createContainerRequest{}, "", fmt.Errorf(
			"%w: ADB port is outside policy",
			ErrInvalidRuntimeSpec,
		)
	}
	if err := r.policy.Network.Validate(); err != nil {
		return createContainerRequest{}, "", fmt.Errorf(
			"%w: %v",
			ErrInvalidRuntimeSpec,
			err,
		)
	}
	if !r.policy.Network.Contains(spec.ContainerIP) ||
		spec.ContainerIP == r.policy.Network.Gateway {
		return createContainerRequest{}, "", fmt.Errorf(
			"%w: container IP is outside the managed subnet",
			ErrInvalidRuntimeSpec,
		)
	}
	if spec.CPUMillicores <= 0 ||
		spec.CPUMillicores > 1_000_000 ||
		spec.MemoryBytes <= 0 ||
		spec.MemoryBytes > 1<<50 ||
		spec.MemorySwapBytes < spec.MemoryBytes ||
		spec.MemorySwapBytes > 1<<50 ||
		spec.PidsLimit <= 0 ||
		spec.PidsLimit > 1_000_000 {
		return createContainerRequest{}, "", fmt.Errorf(
			"%w: resource limits are invalid",
			ErrInvalidRuntimeSpec,
		)
	}
	if spec.Boot.Width < 320 || spec.Boot.Width > 4096 ||
		spec.Boot.Height < 320 || spec.Boot.Height > 4096 ||
		spec.Boot.DPI < 120 || spec.Boot.DPI > 640 ||
		spec.Boot.FPS < 1 || spec.Boot.FPS > 120 ||
		(spec.Boot.GPUMode != "guest" && spec.Boot.GPUMode != "host") {
		return createContainerRequest{}, "", fmt.Errorf(
			"%w: boot profile is outside allowlist",
			ErrInvalidRuntimeSpec,
		)
	}
	if spec.Boot.GPUMode == "host" && r.policy.GPURenderNode == "" {
		return createContainerRequest{}, "", fmt.Errorf(
			"%w: host GPU mode requires a configured render node",
			ErrInvalidRuntimeSpec,
		)
	}
	if spec.Device != nil {
		if err := spec.Device.Profile.Validate(); err != nil {
			return createContainerRequest{}, "", fmt.Errorf(
				"%w: %v",
				ErrInvalidRuntimeSpec,
				err,
			)
		}
		if err := spec.Device.Identity.Validate(); err != nil {
			return createContainerRequest{}, "", fmt.Errorf(
				"%w: %v",
				ErrInvalidRuntimeSpec,
				err,
			)
		}
	}
	name := "redroid-" + spec.InstanceID
	// The serial Android reports is the device's, not the platform's.
	// logical_serial stays the platform's own handle on the instance; nothing
	// downstream reads ro.serialno for identity - the bridge addresses devices by
	// their ADB endpoint, not by serial.
	serial := spec.LogicalSerial
	if spec.Device != nil {
		serial = spec.Device.Identity.Serial
	}
	cmd := []string{
		"androidboot.use_memfd=1",
		"androidboot.serialno=" + serial,
		fmt.Sprintf("androidboot.redroid_width=%d", spec.Boot.Width),
		fmt.Sprintf("androidboot.redroid_height=%d", spec.Boot.Height),
		fmt.Sprintf("androidboot.redroid_dpi=%d", spec.Boot.DPI),
		fmt.Sprintf("androidboot.redroid_fps=%d", spec.Boot.FPS),
		"androidboot.redroid_gpu_mode=" + spec.Boot.GPUMode,
	}
	var devices []deviceMapping
	if spec.Boot.GPUMode == "host" {
		cmd = append(cmd, "androidboot.redroid_gpu_node="+r.policy.GPURenderNode)
		devices = []deviceMapping{{
			PathOnHost:        r.policy.GPURenderNode,
			PathInContainer:   r.policy.GPURenderNode,
			CgroupPermissions: "rwm",
		}}
	}
	cmd = append(cmd,
		// Egress is enforced on the host now. Android must not carry a proxy of
		// its own: a per-network HTTP proxy only binds apps that choose to
		// honour it, and one that disagreed with the host rules would just be a
		// second, weaker opinion about where traffic goes.
		"androidboot.redroid_net_proxy_type=none",
		// Point the resolver at the router. The netfilter rules redirect port 53
		// regardless, so this mainly keeps the instance from being handed an
		// address it has no reason to trust.
		"androidboot.redroid_net_ndns=1",
		"androidboot.redroid_net_dns1="+r.policy.Network.Gateway,
	)
	// Device properties go last so the diff between two specs stays readable,
	// and so the existing arguments keep the exact order they have today.
	endpointMAC := ""
	if spec.Device != nil {
		cmd = append(cmd, spec.Device.Profile.Render()...)
		endpointMAC = spec.Device.Identity.WiFiMAC
	}
	return createContainerRequest{
		Image: spec.ImageDigest,
		Cmd:   cmd,
		Labels: map[string]string{
			ManagedLabel:       "true",
			InstanceIDLabel:    spec.InstanceID,
			ImageIDLabel:       spec.ImageID,
			SchemaVersionLabel: "1",
		},
		ExposedPorts: map[string]struct{}{"5555/tcp": {}},
		Healthcheck: healthConfig{
			Test: []string{
				"CMD",
				"/system/bin/sh",
				"-c",
				`test "$(/system/bin/getprop sys.boot_completed)" = "1"`,
			},
			Interval:    int64(10 * time.Second),
			Timeout:     int64(5 * time.Second),
			Retries:     30,
			StartPeriod: int64(30 * time.Second),
		},
		StopTimeout: 30,
		Networking: networkingConfig{
			EndpointsConfig: map[string]endpointConfig{
				r.policy.Network.Name: {
					IPAMConfig: endpointIPAMConfig{
						IPv4Address: spec.ContainerIP,
					},
					MacAddress: endpointMAC,
				},
			},
		},
		HostConfig: createHostConfig{
			NetworkMode: r.policy.Network.Name,
			Binds:       []string{expectedPath + ":/data:rw"},
			PortBindings: map[string][]portBinding{
				"5555/tcp": {{
					HostIP:   "127.0.0.1",
					HostPort: strconv.Itoa(spec.ADBPort),
				}},
			},
			Privileged:    true,
			NanoCPUs:      spec.CPUMillicores * 1_000_000,
			Memory:        spec.MemoryBytes,
			MemorySwap:    spec.MemorySwapBytes,
			PidsLimit:     spec.PidsLimit,
			Devices:       devices,
			RestartPolicy: restartPolicy{Name: "no"},
			LogConfig: logConfig{
				Type: "local",
				Config: map[string]string{
					"max-size": "20m",
					"max-file": "5",
				},
			},
		},
	}, name, nil
}

func unsafeBootValue(value string) bool {
	return strings.TrimSpace(value) != value || strings.ContainsAny(value, "\t\r\n")
}

func validateOwnership(inspect ContainerInspect, instanceID string) error {
	labels := inspect.Config.Labels
	if labels[ManagedLabel] != "true" ||
		labels[InstanceIDLabel] != instanceID ||
		labels[SchemaVersionLabel] != "1" {
		return fmt.Errorf(
			"%w: container %q is not owned by instance %q",
			ErrRuntimeOwnership,
			inspect.ID,
			instanceID,
		)
	}
	return nil
}

func matchesCreateSpec(
	inspect ContainerInspect,
	request createContainerRequest,
	name string,
) bool {
	expectedBinding := request.HostConfig.PortBindings["5555/tcp"]
	actualBinding := inspect.NetworkSettings.Ports["5555/tcp"]
	return inspect.ID != "" &&
		strings.TrimPrefix(inspect.Name, "/") == name &&
		inspect.Config.Image == request.Image &&
		slicesEqual(inspect.Config.Cmd, request.Cmd) &&
		inspect.Config.Labels[ImageIDLabel] == request.Labels[ImageIDLabel] &&
		healthConfigsEqual(inspect.Config.Healthcheck, request.Healthcheck) &&
		inspect.Config.StopTimeout == request.StopTimeout &&
		inspect.HostConfig.Privileged &&
		inspect.HostConfig.NanoCPUs == request.HostConfig.NanoCPUs &&
		inspect.HostConfig.Memory == request.HostConfig.Memory &&
		inspect.HostConfig.MemorySwap == request.HostConfig.MemorySwap &&
		inspect.HostConfig.PidsLimit == request.HostConfig.PidsLimit &&
		inspect.HostConfig.RestartPolicy == request.HostConfig.RestartPolicy &&
		logConfigsEqual(inspect.HostConfig.LogConfig, request.HostConfig.LogConfig) &&
		slicesEqual(inspect.HostConfig.Binds, request.HostConfig.Binds) &&
		portBindingsEqual(actualBinding, expectedBinding)
}

func healthConfigsEqual(left, right healthConfig) bool {
	return slicesEqual(left.Test, right.Test) &&
		left.Interval == right.Interval &&
		left.Timeout == right.Timeout &&
		left.Retries == right.Retries &&
		left.StartPeriod == right.StartPeriod
}

func logConfigsEqual(left, right logConfig) bool {
	if left.Type != right.Type || len(left.Config) != len(right.Config) {
		return false
	}
	for key, value := range left.Config {
		if right.Config[key] != value {
			return false
		}
	}
	return true
}

func slicesEqual(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

func portBindingsEqual(left, right []portBinding) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

// doRaw is doJSON for endpoints that answer with a stream, not JSON; it reads
// at most execOutputLimit bytes of the body.
func (c *Client) doRaw(
	ctx context.Context,
	method string,
	path string,
	body any,
) ([]byte, error) {
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, fmt.Errorf("encode Docker request: %w", err)
	}
	request, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bytes.NewReader(encoded))
	if err != nil {
		return nil, fmt.Errorf("build Docker request: %w", err)
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := c.httpClient.Do(request)
	if err != nil {
		return nil, fmt.Errorf("%w: %s %s: %v", ErrRuntimeUnavailable, method, path, err)
	}
	defer response.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(response.Body, execOutputLimit))
	if err != nil {
		return nil, fmt.Errorf("%w: read %s %s: %v", ErrRuntimeUnavailable, method, path, err)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		sentinel := ErrRuntimeRejected
		switch {
		case response.StatusCode == http.StatusNotFound:
			sentinel = ErrRuntimeNotFound
		case response.StatusCode == http.StatusConflict:
			sentinel = ErrRuntimeConflict
		case response.StatusCode >= 500:
			sentinel = ErrRuntimeUnavailable
		}
		return nil, fmt.Errorf(
			"%w: Docker %s %s returned %s: %s",
			sentinel, method, path, response.Status,
			strings.TrimSpace(string(payload[:min(len(payload), 1024)])),
		)
	}
	return payload, nil
}

func (c *Client) doJSON(
	ctx context.Context,
	method string,
	path string,
	body any,
	target any,
) (int, error) {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return 0, fmt.Errorf("encode Docker request: %w", err)
		}
		reader = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return 0, fmt.Errorf("build Docker request: %w", err)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.httpClient.Do(request)
	if err != nil {
		return 0, fmt.Errorf("%w: %s %s: %v", ErrRuntimeUnavailable, method, path, err)
	}
	defer response.Body.Close()
	status := response.StatusCode
	if status < 200 || status >= 300 {
		payload, _ := io.ReadAll(io.LimitReader(response.Body, 1024))
		sentinel := ErrRuntimeRejected
		switch {
		case status == http.StatusNotFound:
			sentinel = ErrRuntimeNotFound
		case status == http.StatusConflict:
			sentinel = ErrRuntimeConflict
		case status >= 500:
			sentinel = ErrRuntimeUnavailable
		}
		return status, fmt.Errorf(
			"%w: Docker %s %s returned %s: %s",
			sentinel,
			method,
			path,
			response.Status,
			strings.TrimSpace(string(payload)),
		)
	}
	if target != nil && status != http.StatusNoContent {
		if err := json.NewDecoder(response.Body).Decode(target); err != nil {
			return status, fmt.Errorf(
				"%w: decode Docker %s %s: %v",
				ErrRuntimeRejected,
				method,
				path,
				err,
			)
		}
	}
	return status, nil
}
