package docker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func validRuntimeSpec() ContainerSpec {
	return ContainerSpec{
		InstanceID:      "ins-0123456789abcdef",
		LogicalSerial:   "rd-0123456789abcdef",
		ImageID:         "android-14",
		ImageDigest:     "redroid/redroid@sha256:" + strings.Repeat("a", 64),
		DataPath:        "/srv/redroid/instances/ins-0123456789abcdef/data",
		ADBPort:         56000,
		ContainerIP:     "172.20.0.7",
		CPUMillicores:   1500,
		MemoryBytes:     2 * 1024 * 1024 * 1024,
		MemorySwapBytes: 2 * 1024 * 1024 * 1024,
		PidsLimit:       4096,
		Boot: BootProfile{
			Width:   720,
			Height:  1280,
			DPI:     320,
			FPS:     15,
			GPUMode: "guest",
		},
	}
}

func testNetworkPolicy() domain.InstanceNetworkPolicy {
	return domain.InstanceNetworkPolicy{
		Name:    "redroid-net",
		Subnet:  "172.20.0.0/16",
		Gateway: "172.20.0.1",
		HostMin: 2,
		HostMax: 254,
	}
}

func newTestRuntime(t *testing.T, handler http.Handler) *Runtime {
	t.Helper()
	return newTestRuntimeWithGPU(t, handler, "")
}

func newTestRuntimeWithGPU(
	t *testing.T,
	handler http.Handler,
	renderNode string,
) *Runtime {
	t.Helper()
	httpClient := &http.Client{Transport: roundTripFunc(func(
		request *http.Request,
	) (*http.Response, error) {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		return recorder.Result(), nil
	})}
	runtime, err := NewRuntime(
		NewHTTPClient("http://docker", "1.53", httpClient),
		RuntimePolicy{
			DataRoot:      "/srv/redroid/instances",
			ADBPortMin:    56000,
			ADBPortMax:    56099,
			GPURenderNode: renderNode,
			Network:       testNetworkPolicy(),
		},
	)
	if err != nil {
		t.Fatalf("NewRuntime() error = %v", err)
	}
	return runtime
}

func TestCreateContainerUsesFixedSecurityAndResourceTemplate(t *testing.T) {
	var received map[string]any
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		if request.Method != http.MethodPost ||
			request.URL.Path != "/v1.53/containers/create" {
			t.Fatalf("request = %s %s", request.Method, request.URL.Path)
		}
		if request.URL.Query().Get("name") != "redroid-ins-0123456789abcdef" {
			t.Fatalf("name = %q", request.URL.Query().Get("name"))
		}
		if request.Header.Get("Content-Type") != "application/json" {
			t.Fatalf("Content-Type = %q", request.Header.Get("Content-Type"))
		}
		if err := json.NewDecoder(request.Body).Decode(&received); err != nil {
			t.Fatalf("decode create request: %v", err)
		}
		writer.Header().Set("Content-Type", "application/json")
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte(`{"Id":"container-1","Warnings":[]}`))
	}))

	result, err := runtime.CreateContainer(context.Background(), validRuntimeSpec())
	if err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
	if result.ContainerID != "container-1" || !result.Created {
		t.Fatalf("result = %#v", result)
	}
	if _, found := received["Env"]; found {
		t.Fatal("create request unexpectedly contains Env")
	}
	host := received["HostConfig"].(map[string]any)
	if host["Privileged"] != true ||
		host["NanoCpus"] != float64(1_500_000_000) ||
		host["Memory"] != float64(2*1024*1024*1024) ||
		host["PidsLimit"] != float64(4096) {
		t.Fatalf("HostConfig = %#v", host)
	}
	binds := host["Binds"].([]any)
	if len(binds) != 1 ||
		binds[0] != "/srv/redroid/instances/ins-0123456789abcdef/data:/data:rw" {
		t.Fatalf("Binds = %#v", binds)
	}
	bindings := host["PortBindings"].(map[string]any)["5555/tcp"].([]any)
	binding := bindings[0].(map[string]any)
	if binding["HostIp"] != "127.0.0.1" || binding["HostPort"] != "56000" {
		t.Fatalf("PortBindings = %#v", bindings)
	}
	labels := received["Labels"].(map[string]any)
	for key, expected := range map[string]string{
		ManagedLabel:       "true",
		InstanceIDLabel:    "ins-0123456789abcdef",
		ImageIDLabel:       "android-14",
		SchemaVersionLabel: "1",
	} {
		if labels[key] != expected {
			t.Fatalf("label %s = %#v", key, labels[key])
		}
	}
}

func TestCreateConflictReusesOnlyAnExactlyMatchingOwnedContainer(t *testing.T) {
	spec := validRuntimeSpec()
	var createRequest createContainerRequest
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		switch {
		case request.Method == http.MethodPost &&
			request.URL.Path == "/v1.53/containers/create":
			if err := json.NewDecoder(request.Body).Decode(&createRequest); err != nil {
				t.Fatalf("decode create: %v", err)
			}
			http.Error(writer, "name conflict", http.StatusConflict)
		case request.Method == http.MethodGet &&
			request.URL.Path == "/v1.53/containers/redroid-ins-0123456789abcdef/json":
			writeMatchingInspect(t, writer, "container-existing", request.URL.Path, createRequest)
		default:
			t.Fatalf("unexpected request %s %s", request.Method, request.URL.Path)
		}
	}))

	result, err := runtime.CreateContainer(context.Background(), spec)
	if err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
	if result.ContainerID != "container-existing" || result.Created {
		t.Fatalf("result = %#v", result)
	}
}

func TestCreateConflictRejectsForeignOrDriftedContainer(t *testing.T) {
	for _, test := range []struct {
		name   string
		mutate func(*ContainerInspect)
		want   error
	}{
		{
			name: "foreign ownership",
			mutate: func(inspect *ContainerInspect) {
				inspect.Config.Labels[InstanceIDLabel] = "ins-foreign"
			},
			want: ErrRuntimeOwnership,
		},
		{
			name: "resource drift",
			mutate: func(inspect *ContainerInspect) {
				inspect.HostConfig.Memory++
			},
			want: ErrRuntimeConflict,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			var createRequest createContainerRequest
			runtime := newTestRuntime(t, http.HandlerFunc(func(
				writer http.ResponseWriter,
				request *http.Request,
			) {
				if request.Method == http.MethodPost {
					_ = json.NewDecoder(request.Body).Decode(&createRequest)
					http.Error(writer, "conflict", http.StatusConflict)
					return
				}
				inspect := matchingInspect(
					"container-existing",
					"redroid-ins-0123456789abcdef",
					createRequest,
				)
				test.mutate(&inspect)
				writer.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(writer).Encode(inspect)
			}))
			_, err := runtime.CreateContainer(context.Background(), validRuntimeSpec())
			if !errors.Is(err, test.want) {
				t.Fatalf("error = %v, want %v", err, test.want)
			}
		})
	}
}

func TestMutationChecksOwnershipBeforeCallingDockerAction(t *testing.T) {
	actionCalls := 0
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		if request.Method == http.MethodGet {
			inspect := ContainerInspect{ID: "container-1"}
			inspect.Config.Labels = map[string]string{
				ManagedLabel:       "true",
				InstanceIDLabel:    "ins-other",
				SchemaVersionLabel: "1",
			}
			_ = json.NewEncoder(writer).Encode(inspect)
			return
		}
		actionCalls++
		writer.WriteHeader(http.StatusNoContent)
	}))
	ref := OwnedContainerRef{
		ID:         "container-1",
		InstanceID: "ins-0123456789abcdef",
	}
	for name, action := range map[string]func() error{
		"start": func() error {
			return runtime.StartContainer(context.Background(), ref)
		},
		"stop": func() error {
			return runtime.StopContainer(context.Background(), ref, 30*time.Second)
		},
		"remove": func() error {
			return runtime.RemoveContainer(context.Background(), ref)
		},
	} {
		t.Run(name, func(t *testing.T) {
			if err := action(); !errors.Is(err, ErrRuntimeOwnership) {
				t.Fatalf("error = %v", err)
			}
		})
	}
	if actionCalls != 0 {
		t.Fatalf("action calls = %d", actionCalls)
	}
}

func TestLifecycleMutationsAreIdempotent(t *testing.T) {
	var mutex sync.Mutex
	calls := make(map[string]int)
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		mutex.Lock()
		calls[request.Method+" "+request.URL.Path]++
		mutex.Unlock()
		if request.Method == http.MethodGet {
			writeOwnedInspect(writer, "container-1", "ins-0123456789abcdef")
			return
		}
		switch {
		case strings.HasSuffix(request.URL.Path, "/start"):
			writer.WriteHeader(http.StatusNotModified)
		case strings.HasSuffix(request.URL.Path, "/stop"):
			if request.URL.Query().Get("t") != "30" {
				t.Fatalf("stop timeout = %s", request.URL.Query().Get("t"))
			}
			writer.WriteHeader(http.StatusNotModified)
		case request.Method == http.MethodDelete:
			if request.URL.Query().Get("force") != "false" ||
				request.URL.Query().Get("v") != "false" {
				t.Fatalf("remove query = %s", request.URL.RawQuery)
			}
			writer.WriteHeader(http.StatusNoContent)
		default:
			t.Fatalf("unexpected action %s %s", request.Method, request.URL.Path)
		}
	}))
	ref := OwnedContainerRef{ID: "container-1", InstanceID: "ins-0123456789abcdef"}
	if err := runtime.StartContainer(context.Background(), ref); err != nil {
		t.Fatalf("StartContainer() error = %v", err)
	}
	if err := runtime.StopContainer(
		context.Background(),
		ref,
		30*time.Second,
	); err != nil {
		t.Fatalf("StopContainer() error = %v", err)
	}
	if err := runtime.RemoveContainer(context.Background(), ref); err != nil {
		t.Fatalf("RemoveContainer() error = %v", err)
	}
	for _, path := range []string{
		"POST /v1.53/containers/container-1/start",
		"POST /v1.53/containers/container-1/stop",
		"DELETE /v1.53/containers/container-1",
	} {
		if calls[path] != 1 {
			t.Fatalf("%s calls = %d", path, calls[path])
		}
	}
}

func TestRemoveTreatsAlreadyMissingContainerAsSuccess(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		_ *http.Request,
	) {
		http.Error(writer, "not found", http.StatusNotFound)
	}))
	err := runtime.RemoveContainer(context.Background(), OwnedContainerRef{
		ID:         "container-gone",
		InstanceID: "ins-0123456789abcdef",
	})
	if err != nil {
		t.Fatalf("RemoveContainer() error = %v", err)
	}
}

func TestStopTreatsAlreadyMissingContainerAsSuccess(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		_ *http.Request,
	) {
		http.Error(writer, "not found", http.StatusNotFound)
	}))
	err := runtime.StopContainer(
		context.Background(),
		OwnedContainerRef{
			ID:         "container-gone",
			InstanceID: "ins-0123456789abcdef",
		},
		30*time.Second,
	)
	if err != nil {
		t.Fatalf("StopContainer() error = %v", err)
	}
}

func TestRuntimeRejectsUnsafeSpecWithoutDockerRequest(t *testing.T) {
	requests := 0
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		http.ResponseWriter,
		*http.Request,
	) {
		requests++
	}))
	tests := []func(*ContainerSpec){
		func(spec *ContainerSpec) { spec.ImageDigest = "redroid/redroid:latest" },
		func(spec *ContainerSpec) { spec.DataPath = "/etc" },
		func(spec *ContainerSpec) { spec.ADBPort = 5555 },
		func(spec *ContainerSpec) { spec.Boot.GPUMode = "host" },
		func(spec *ContainerSpec) { spec.PidsLimit = 0 },
	}
	for index, mutate := range tests {
		spec := validRuntimeSpec()
		mutate(&spec)
		if _, err := runtime.CreateContainer(
			context.Background(),
			spec,
		); !errors.Is(err, ErrInvalidRuntimeSpec) {
			t.Fatalf("case %d error = %v", index, err)
		}
	}
	if requests != 0 {
		t.Fatalf("unsafe specs made %d Docker requests", requests)
	}
}

func TestCreateContainerAcceptsCatalogImageIdentifierWithDot(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		if request.Method != http.MethodPost || request.URL.Path != "/v1.53/containers/create" {
			t.Fatalf("request = %s %s", request.Method, request.URL.Path)
		}
		writer.Header().Set("Content-Type", "application/json")
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte(`{"Id":"container-dot","Warnings":[]}`))
	}))
	spec := validRuntimeSpec()
	spec.ImageID = "android-8.1"

	result, err := runtime.CreateContainer(context.Background(), spec)
	if err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
	if result.ContainerID != "container-dot" {
		t.Fatalf("result = %#v", result)
	}
}

func TestRuntimeMapsDockerServerFailure(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		_ *http.Request,
	) {
		http.Error(writer, "daemon unavailable", http.StatusServiceUnavailable)
	}))
	_, err := runtime.CreateContainer(context.Background(), validRuntimeSpec())
	if !errors.Is(err, ErrRuntimeUnavailable) {
		t.Fatalf("error = %v", err)
	}
}

func TestRuntimeMapsTransportFailure(t *testing.T) {
	client := NewHTTPClient(
		"http://docker",
		"1.53",
		&http.Client{Transport: roundTripFunc(func(
			*http.Request,
		) (*http.Response, error) {
			return nil, errors.New("socket unavailable")
		})},
	)
	runtime, err := NewRuntime(client, RuntimePolicy{
		DataRoot:   "/srv/redroid/instances",
		ADBPortMin: 56000,
		ADBPortMax: 56099,
		Network:    testNetworkPolicy(),
	})
	if err != nil {
		t.Fatalf("NewRuntime() error = %v", err)
	}
	_, err = runtime.CreateContainer(context.Background(), validRuntimeSpec())
	if !errors.Is(err, ErrRuntimeUnavailable) {
		t.Fatalf("error = %v", err)
	}
}

func matchingInspect(
	id string,
	name string,
	request createContainerRequest,
) ContainerInspect {
	inspect := ContainerInspect{ID: id, Name: "/" + name}
	inspect.Config.Image = request.Image
	inspect.Config.Cmd = request.Cmd
	inspect.Config.Labels = request.Labels
	inspect.Config.Healthcheck = request.Healthcheck
	inspect.Config.StopTimeout = request.StopTimeout
	inspect.HostConfig.Binds = request.HostConfig.Binds
	inspect.HostConfig.Privileged = request.HostConfig.Privileged
	inspect.HostConfig.NanoCPUs = request.HostConfig.NanoCPUs
	inspect.HostConfig.Memory = request.HostConfig.Memory
	inspect.HostConfig.MemorySwap = request.HostConfig.MemorySwap
	inspect.HostConfig.PidsLimit = request.HostConfig.PidsLimit
	inspect.HostConfig.RestartPolicy = request.HostConfig.RestartPolicy
	inspect.HostConfig.LogConfig = request.HostConfig.LogConfig
	inspect.NetworkSettings.Ports = request.HostConfig.PortBindings
	return inspect
}

func writeMatchingInspect(
	t *testing.T,
	writer http.ResponseWriter,
	id string,
	path string,
	request createContainerRequest,
) {
	t.Helper()
	parts := strings.Split(path, "/")
	name := parts[len(parts)-2]
	writer.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(writer).Encode(matchingInspect(id, name, request)); err != nil {
		t.Fatalf("encode inspect: %v", err)
	}
}

func writeOwnedInspect(writer http.ResponseWriter, id string, instanceID string) {
	inspect := ContainerInspect{ID: id, Name: "/redroid-" + instanceID}
	inspect.Config.Labels = map[string]string{
		ManagedLabel:       "true",
		InstanceIDLabel:    instanceID,
		SchemaVersionLabel: "1",
	}
	writer.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(writer).Encode(inspect)
}

func TestRuntimeTemplateUsesExpectedBootArguments(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		var body createContainerRequest
		_ = json.NewDecoder(request.Body).Decode(&body)
		expected := []string{
			"androidboot.use_memfd=1",
			"androidboot.serialno=rd-0123456789abcdef",
			"androidboot.redroid_width=720",
			"androidboot.redroid_height=1280",
			"androidboot.redroid_dpi=320",
			"androidboot.redroid_fps=15",
			"androidboot.redroid_gpu_mode=guest",
			"androidboot.redroid_net_proxy_type=none",
			"androidboot.redroid_net_ndns=1",
			"androidboot.redroid_net_dns1=172.20.0.1",
		}
		if !slicesEqual(body.Cmd, expected) {
			t.Fatalf("Cmd = %#v", body.Cmd)
		}
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte(
			fmt.Sprintf(`{"Id":%s}`, strconv.Quote("container-boot")),
		))
	}))
	if _, err := runtime.CreateContainer(
		context.Background(),
		validRuntimeSpec(),
	); err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
}

// Egress is decided by the host router now, so the container template must
// always tell Android there is no proxy and point it at the router's resolver.
// A per-instance proxy here would be a second, weaker opinion about where
// traffic goes - one that only apps choosing to honour it would follow.
func TestRuntimeTemplateNeverConfiguresAnAndroidProxy(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		var body createContainerRequest
		_ = json.NewDecoder(request.Body).Decode(&body)
		for _, argument := range body.Cmd {
			if strings.HasPrefix(argument, "androidboot.redroid_net_proxy_") &&
				argument != "androidboot.redroid_net_proxy_type=none" {
				t.Fatalf("template still configures an Android proxy: %q", argument)
			}
		}
		if !containsString(body.Cmd, "androidboot.redroid_net_dns1=172.20.0.1") {
			t.Fatalf("Cmd %#v does not point DNS at the router", body.Cmd)
		}
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte(`{"Id":"container-proxy"}`))
	}))
	if _, err := runtime.CreateContainer(
		context.Background(),
		validRuntimeSpec(),
	); err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
}

// The address is the only thing the host router keys egress on, so a container
// that came up on the wrong network or with no address at all would be
// unroutable - refuse to create it rather than let it boot dark.
func TestRuntimeTemplatePinsTheAllocatedAddress(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		var body createContainerRequest
		_ = json.NewDecoder(request.Body).Decode(&body)
		if body.HostConfig.NetworkMode != "redroid-net" {
			t.Fatalf("NetworkMode = %q", body.HostConfig.NetworkMode)
		}
		endpoint, ok := body.Networking.EndpointsConfig["redroid-net"]
		if !ok || endpoint.IPAMConfig.IPv4Address != "172.20.0.7" {
			t.Fatalf("EndpointsConfig = %#v", body.Networking.EndpointsConfig)
		}
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte(`{"Id":"container-net"}`))
	}))
	if _, err := runtime.CreateContainer(
		context.Background(),
		validRuntimeSpec(),
	); err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
}

func TestRuntimeRejectsAddressOutsideTheManagedSubnet(t *testing.T) {
	for _, address := range []string{"", "10.1.2.3", "172.20.0.1"} {
		runtime := newTestRuntime(t, http.HandlerFunc(func(
			writer http.ResponseWriter,
			request *http.Request,
		) {
			t.Fatalf("Docker was called for address %q", address)
		}))
		spec := validRuntimeSpec()
		spec.ContainerIP = address
		if _, err := runtime.CreateContainer(context.Background(), spec); !errors.Is(
			err,
			ErrInvalidRuntimeSpec,
		) {
			t.Fatalf("CreateContainer(%q) error = %v", address, err)
		}
	}
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func TestRuntimeTemplateMapsHostGPURenderNode(t *testing.T) {
	runtime := newTestRuntimeWithGPU(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		var body createContainerRequest
		_ = json.NewDecoder(request.Body).Decode(&body)
		expected := []string{
			"androidboot.use_memfd=1",
			"androidboot.serialno=rd-0123456789abcdef",
			"androidboot.redroid_width=720",
			"androidboot.redroid_height=1280",
			"androidboot.redroid_dpi=320",
			"androidboot.redroid_fps=15",
			"androidboot.redroid_gpu_mode=host",
			"androidboot.redroid_gpu_node=/dev/dri/renderD128",
			"androidboot.redroid_net_proxy_type=none",
			"androidboot.redroid_net_ndns=1",
			"androidboot.redroid_net_dns1=172.20.0.1",
		}
		if !slicesEqual(body.Cmd, expected) {
			t.Fatalf("Cmd = %#v", body.Cmd)
		}
		if len(body.HostConfig.Devices) != 1 ||
			body.HostConfig.Devices[0].PathOnHost != "/dev/dri/renderD128" ||
			body.HostConfig.Devices[0].PathInContainer != "/dev/dri/renderD128" ||
			body.HostConfig.Devices[0].CgroupPermissions != "rwm" {
			t.Fatalf("Devices = %#v", body.HostConfig.Devices)
		}
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte(
			fmt.Sprintf(`{"Id":%s}`, strconv.Quote("container-gpu")),
		))
	}), "/dev/dri/renderD128")
	spec := validRuntimeSpec()
	spec.Boot.GPUMode = "host"
	if _, err := runtime.CreateContainer(context.Background(), spec); err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
}

func TestRuntimeGuestModeMapsNoDevice(t *testing.T) {
	runtime := newTestRuntimeWithGPU(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		var body createContainerRequest
		_ = json.NewDecoder(request.Body).Decode(&body)
		if len(body.HostConfig.Devices) != 0 {
			t.Fatalf("Devices = %#v", body.HostConfig.Devices)
		}
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte(
			fmt.Sprintf(`{"Id":%s}`, strconv.Quote("container-guest")),
		))
	}), "/dev/dri/renderD128")
	if _, err := runtime.CreateContainer(
		context.Background(),
		validRuntimeSpec(),
	); err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
}

func TestRuntimeRejectsHostGPUModeWithoutRenderNode(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		_ *http.Request,
	) {
		t.Fatal("Docker must not be called")
		writer.WriteHeader(http.StatusCreated)
	}))
	spec := validRuntimeSpec()
	spec.Boot.GPUMode = "host"
	_, err := runtime.CreateContainer(context.Background(), spec)
	if !errors.Is(err, ErrInvalidRuntimeSpec) {
		t.Fatalf("CreateContainer() error = %v", err)
	}
}

func TestRuntimeRejectsUnknownGPUMode(t *testing.T) {
	runtime := newTestRuntimeWithGPU(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		_ *http.Request,
	) {
		t.Fatal("Docker must not be called")
		writer.WriteHeader(http.StatusCreated)
	}), "/dev/dri/renderD128")
	spec := validRuntimeSpec()
	spec.Boot.GPUMode = "passthrough"
	_, err := runtime.CreateContainer(context.Background(), spec)
	if !errors.Is(err, ErrInvalidRuntimeSpec) {
		t.Fatalf("CreateContainer() error = %v", err)
	}
}

func TestNewRuntimeRejectsUnsafeGPURenderNode(t *testing.T) {
	for _, node := range []string{
		"/dev/dri/card0",
		"/dev/kmsg",
		"renderD128",
		"/dev/dri/../../etc/passwd",
	} {
		_, err := NewRuntime(
			NewHTTPClient("http://docker", "1.53", http.DefaultClient),
			RuntimePolicy{
				DataRoot:      "/srv/redroid/instances",
				ADBPortMin:    56000,
				ADBPortMax:    56099,
				GPURenderNode: node,
				Network:       testNetworkPolicy(),
			},
		)
		if !errors.Is(err, ErrInvalidRuntimeSpec) {
			t.Fatalf("NewRuntime(%q) error = %v", node, err)
		}
	}
}

func testDeviceSpec(t *testing.T) *DeviceSpec {
	t.Helper()
	profile := domain.DeviceProfile{
		ID:     "galaxy-s24-ultra-a14",
		Status: "approved",
		Spec: domain.DeviceProfileSpec{
			Brand:          "samsung",
			Manufacturer:   "samsung",
			Model:          "SM-S928B",
			Device:         "e3q",
			ProductName:    "e3qxxx",
			AndroidRelease: "14",
			BuildID:        "UP1A.231005.007",
			Incremental:    "S928BXXU1AXBA",
			SecurityPatch:  "2025-09-01",
			SerialCharset:  "alnum-upper",
			SerialLength:   11,
			MACPrefix:      "a4:50:46",
		},
	}
	seed := make([]byte, domain.IdentitySeedBytes)
	for index := range seed {
		seed[index] = byte(index)
	}
	identity, err := domain.DeriveIdentity(
		"ins-0123456789abcdef",
		profile,
		seed,
	)
	if err != nil {
		t.Fatalf("derive identity: %v", err)
	}
	return &DeviceSpec{Profile: profile.Spec, Identity: identity}
}

// A device profile has to reach the container as boot arguments appended to the
// existing template, and the serial Android reports has to become the device's
// rather than the platform's internal handle.
func TestRuntimeTemplateCarriesTheDeviceProfile(t *testing.T) {
	device := testDeviceSpec(t)
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		var body createContainerRequest
		_ = json.NewDecoder(request.Body).Decode(&body)

		if body.Cmd[1] != "androidboot.serialno="+device.Identity.Serial {
			t.Errorf("serial argument = %q", body.Cmd[1])
		}
		for _, want := range []string{
			"ro.product.model=SM-S928B",
			"ro.product.vendor_dlkm.model=SM-S928B",
			"ro.build.fingerprint=samsung/e3qxxx/e3q:14/UP1A.231005.007/S928BXXU1AXBA:user/release-keys",
			"ro.debuggable=0",
		} {
			if !slicesContains(body.Cmd, want) {
				t.Errorf("Cmd missing %q", want)
			}
		}
		// The pre-existing arguments must keep the exact order they had before
		// profiles existed, so an instance without one sees no change at all.
		for index, want := range []string{
			"androidboot.use_memfd=1",
			"",
			"androidboot.redroid_width=720",
		} {
			if want != "" && body.Cmd[index] != want {
				t.Errorf("Cmd[%d] = %q, want %q", index, body.Cmd[index], want)
			}
		}
		endpoint := body.Networking.EndpointsConfig["redroid-net"]
		if endpoint.MacAddress != device.Identity.WiFiMAC {
			t.Errorf("endpoint MAC = %q, want %q",
				endpoint.MacAddress, device.Identity.WiFiMAC)
		}
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte(`{"Id":"container-device"}`))
	}))

	spec := validRuntimeSpec()
	spec.Device = device
	if _, err := runtime.CreateContainer(context.Background(), spec); err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
}

// Without a profile the container template has to be byte-for-byte what it was,
// including the platform's own serial and an empty endpoint MAC.
func TestRuntimeTemplateUnchangedWithoutADeviceProfile(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		var body createContainerRequest
		_ = json.NewDecoder(request.Body).Decode(&body)
		if len(body.Cmd) != 10 {
			t.Errorf("Cmd length = %d, want 10: %#v", len(body.Cmd), body.Cmd)
		}
		if body.Cmd[1] != "androidboot.serialno=rd-0123456789abcdef" {
			t.Errorf("serial argument = %q", body.Cmd[1])
		}
		if body.Networking.EndpointsConfig["redroid-net"].MacAddress != "" {
			t.Error("endpoint MAC set without a device profile")
		}
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte(`{"Id":"container-plain"}`))
	}))
	if _, err := runtime.CreateContainer(
		context.Background(),
		validRuntimeSpec(),
	); err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
}

// Changing the profile changes Cmd, and Cmd is what matchesCreateSpec compares.
// That is the whole reason the profile rides on the command line: "the instance
// needs rebuilding" falls out of the reconciler that already exists.
func TestDeviceProfileChangeMakesTheContainerStopMatching(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		http.ResponseWriter, *http.Request,
	) {
	}))
	spec := validRuntimeSpec()
	spec.Device = testDeviceSpec(t)

	before, name, err := runtime.buildCreateRequest(spec)
	if err != nil {
		t.Fatalf("buildCreateRequest: %v", err)
	}
	inspect := ContainerInspect{ID: "c1", Name: "/" + name}
	inspect.Config.Image = before.Image
	inspect.Config.Cmd = before.Cmd
	inspect.Config.Labels = before.Labels
	inspect.Config.Healthcheck = before.Healthcheck
	inspect.Config.StopTimeout = before.StopTimeout
	inspect.HostConfig.Privileged = true
	inspect.HostConfig.NanoCPUs = before.HostConfig.NanoCPUs
	inspect.HostConfig.Memory = before.HostConfig.Memory
	inspect.HostConfig.MemorySwap = before.HostConfig.MemorySwap
	inspect.HostConfig.PidsLimit = before.HostConfig.PidsLimit
	inspect.HostConfig.RestartPolicy = before.HostConfig.RestartPolicy
	inspect.HostConfig.LogConfig = before.HostConfig.LogConfig
	inspect.HostConfig.Binds = before.HostConfig.Binds
	inspect.NetworkSettings.Ports = map[string][]portBinding{
		"5555/tcp": before.HostConfig.PortBindings["5555/tcp"],
	}
	if !matchesCreateSpec(inspect, before, name) {
		t.Fatal("a container built from the spec should match it")
	}

	spec.Device.Profile.Model = "SM-S921B"
	after, _, err := runtime.buildCreateRequest(spec)
	if err != nil {
		t.Fatalf("buildCreateRequest: %v", err)
	}
	if matchesCreateSpec(inspect, after, name) {
		t.Fatal("changing the device profile left the container matching")
	}
}

func TestRuntimeRejectsAnUnrenderableDeviceProfile(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		http.ResponseWriter, *http.Request,
	) {
		t.Fatal("Docker must not be called for an invalid device profile")
	}))
	spec := validRuntimeSpec()
	spec.Device = testDeviceSpec(t)
	spec.Device.Profile.Model = "Pixel\u00a08" // U+00A0, not a space

	if _, err := runtime.CreateContainer(context.Background(), spec); err == nil {
		t.Fatal("expected a look-alike space in the model to be rejected")
	}
}

// A spaced model is legal now, and the boot arguments simply do not carry it -
// the identity file does. What must never happen is a truncated value reaching
// the container.
func TestRuntimeNeverPutsASpacedValueOnTheCommandLine(t *testing.T) {
	device := testDeviceSpec(t)
	device.Profile.Model = "Pixel 8"
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		var body createContainerRequest
		_ = json.NewDecoder(request.Body).Decode(&body)
		for _, argument := range body.Cmd {
			if strings.Contains(argument, " ") {
				t.Errorf("boot argument carries a space: %q", argument)
			}
			if strings.HasPrefix(argument, "ro.product.model=") {
				t.Errorf("rendered a model the parser would truncate: %q", argument)
			}
		}
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte(`{"Id":"container-spaced"}`))
	}))
	spec := validRuntimeSpec()
	spec.Device = device
	if _, err := runtime.CreateContainer(context.Background(), spec); err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
}

func slicesContains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func TestExecInContainerRunsAsRootAndReturnsExitCodeAndOutput(t *testing.T) {
	var created map[string]any
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		switch {
		case request.Method == http.MethodGet &&
			strings.HasSuffix(request.URL.Path, "/containers/container-1/json"):
			writeOwnedInspect(writer, "container-1", "ins-0123456789abcdef")
		case request.Method == http.MethodPost &&
			strings.HasSuffix(request.URL.Path, "/containers/container-1/exec"):
			if err := json.NewDecoder(request.Body).Decode(&created); err != nil {
				t.Fatalf("decode exec create: %v", err)
			}
			writer.WriteHeader(http.StatusCreated)
			_, _ = writer.Write([]byte(`{"Id":"exec-1"}`))
		case request.Method == http.MethodPost &&
			strings.HasSuffix(request.URL.Path, "/exec/exec-1/start"):
			// stdout frame "upd" + stderr frame "ated\n"
			frame := func(stream byte, payload string) []byte {
				header := []byte{stream, 0, 0, 0, 0, 0, 0, byte(len(payload))}
				return append(header, payload...)
			}
			_, _ = writer.Write(append(frame(1, "upd"), frame(2, "ated\n")...))
		case request.Method == http.MethodGet &&
			strings.HasSuffix(request.URL.Path, "/exec/exec-1/json"):
			_, _ = writer.Write([]byte(`{"ExitCode":3,"Running":false}`))
		default:
			t.Fatalf("unexpected %s %s", request.Method, request.URL.Path)
		}
	}))
	result, err := runtime.ExecInContainer(
		context.Background(),
		OwnedContainerRef{ID: "container-1", InstanceID: "ins-0123456789abcdef"},
		ExecSpec{Cmd: []string{"/system/bin/sh", "-c", "true"}, Env: []string{"A=b"}},
	)
	if err != nil {
		t.Fatalf("ExecInContainer() error = %v", err)
	}
	if result.ExitCode != 3 || result.Output != "updated\n" {
		t.Fatalf("result = %#v", result)
	}
	if created["User"] != "0" || created["AttachStdout"] != true {
		t.Fatalf("exec create = %#v", created)
	}
	if env, _ := created["Env"].([]any); len(env) != 1 || env[0] != "A=b" {
		t.Fatalf("exec env = %#v", created["Env"])
	}
}

func TestExecInContainerRefusesAContainerItDoesNotOwn(t *testing.T) {
	runtime := newTestRuntime(t, http.HandlerFunc(func(
		writer http.ResponseWriter,
		request *http.Request,
	) {
		if request.Method != http.MethodGet {
			t.Fatalf("no exec may be created: %s %s", request.Method, request.URL.Path)
		}
		writeOwnedInspect(writer, "container-1", "ins-someone-else")
	}))
	_, err := runtime.ExecInContainer(
		context.Background(),
		OwnedContainerRef{ID: "container-1", InstanceID: "ins-0123456789abcdef"},
		ExecSpec{Cmd: []string{"true"}},
	)
	if !errors.Is(err, ErrRuntimeOwnership) {
		t.Fatalf("error = %v", err)
	}
}
