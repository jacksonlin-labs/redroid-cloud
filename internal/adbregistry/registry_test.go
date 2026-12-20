package adbregistry

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/adb"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/publication"
)

const (
	readySerial  = "127.0.0.1:56000"
	exitStatus1  = "exit status 1"
	providerPort = "5038"
)

// fakeProvider plays the adb CLI against a provider server whose device table
// and boot property the test controls. Outputs and exit codes are the ones
// adb 34.0.4 prints on the LAN host (and, for an unreachable server, what adb
// prints when -H names a server that is not listening).
type fakeProvider struct {
	t       *testing.T
	down    bool
	devices map[string]string
	// boot holds successive sys.boot_completed values per serial; the last
	// value repeats.
	boot  map[string][]string
	calls [][]string
}

func (provider *fakeProvider) Run(
	_ context.Context,
	name string,
	args ...string,
) ([]byte, error) {
	provider.calls = append(provider.calls, append([]string{}, args...))
	exit := errors.New(exitStatus1)
	if name != "/usr/bin/adb" ||
		len(args) < 4 ||
		!slices.Equal(args[:4], []string{"-H", "127.0.0.1", "-P", providerPort}) {
		provider.t.Errorf("adb invoked as %s %v", name, args)
		return nil, exit
	}
	if provider.down {
		return []byte("* cannot start server on remote host\n" +
			"adb: failed to check server version: cannot connect to daemon at " +
			"tcp:127.0.0.1:5038: failed to connect to '127.0.0.1:5038': Connection refused\n"), exit
	}
	command := args[4:]
	switch {
	case slices.Equal(command, []string{"devices"}):
		var listing strings.Builder
		listing.WriteString("List of devices attached\n")
		serials := make([]string, 0, len(provider.devices))
		for serial := range provider.devices {
			serials = append(serials, serial)
		}
		slices.Sort(serials)
		for _, serial := range serials {
			listing.WriteString(serial + "\t" + provider.devices[serial] + "\n")
		}
		listing.WriteString("\n")
		return []byte(listing.String()), nil
	case len(command) == 2 && command[0] == "connect":
		provider.devices[command[1]] = "device"
		return []byte("connected to " + command[1] + "\n"), nil
	case len(command) == 2 && command[0] == "disconnect":
		if _, ok := provider.devices[command[1]]; !ok {
			return []byte("error: no such device '" + command[1] + "'\n"), exit
		}
		delete(provider.devices, command[1])
		return []byte("disconnected " + command[1] + "\n"), nil
	case len(command) == 5 &&
		command[0] == "-s" &&
		slices.Equal(command[2:], []string{"shell", "getprop", "sys.boot_completed"}):
		serial := command[1]
		state, ok := provider.devices[serial]
		switch {
		case !ok:
			return []byte("adb: device '" + serial + "' not found\n"), exit
		case state == "offline":
			return []byte("adb: device offline\n"), exit
		case state == "unauthorized":
			return []byte("adb: device unauthorized.\n" +
				"This adb server's $ADB_VENDOR_KEYS is not set\n"), exit
		}
		values := provider.boot[serial]
		if len(values) == 0 {
			return []byte("\n"), nil
		}
		value := values[0]
		if len(values) > 1 {
			provider.boot[serial] = values[1:]
		}
		return []byte(value + "\n"), nil
	}
	provider.t.Errorf("unexpected adb command %v", command)
	return nil, exit
}

func (provider *fakeProvider) shells() int {
	count := 0
	for _, call := range provider.calls {
		if slices.Contains(call, "shell") {
			count++
		}
	}
	return count
}

func providerClient(t *testing.T, provider *fakeProvider) *adb.Client {
	t.Helper()
	client, err := adb.NewClient(adb.Config{
		Executable: "/usr/bin/adb",
		ServerHost: "127.0.0.1",
		ServerPort: 5038,
		TargetHost: "127.0.0.1",
		PortMin:    56000,
		PortMax:    56099,
	}, provider)
	if err != nil {
		t.Fatalf("adb.NewClient() error = %v", err)
	}
	return client
}

func testRegistry(t *testing.T, provider *fakeProvider) *Registry {
	t.Helper()
	registry, err := New(providerClient(t, provider))
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	return registry
}

func TestDeviceReportsProviderState(t *testing.T) {
	for _, test := range []struct {
		name   string
		state  string
		boot   []string
		want   publication.DeviceStatus
		shells int
	}{
		{
			name: "missing",
			want: publication.DeviceStatus{Serial: readySerial},
		},
		{
			name:  "offline",
			state: "offline",
			want:  publication.DeviceStatus{Serial: readySerial, Present: true},
		},
		{
			name:  "unauthorized",
			state: "unauthorized",
			want:  publication.DeviceStatus{Serial: readySerial, Present: true},
		},
		{
			name:   "boot property not set yet",
			state:  "device",
			want:   publication.DeviceStatus{Serial: readySerial, Present: true},
			shells: 1,
		},
		{
			name:   "boot not completed",
			state:  "device",
			boot:   []string{"0"},
			want:   publication.DeviceStatus{Serial: readySerial, Present: true},
			shells: 1,
		},
		{
			name:   "ready",
			state:  "device",
			boot:   []string{"1"},
			want:   publication.DeviceStatus{Serial: readySerial, Present: true, Ready: true},
			shells: 1,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			provider := &fakeProvider{
				t: t,
				devices: map[string]string{
					"127.0.0.1:56001": "device",
				},
				boot: map[string][]string{
					"127.0.0.1:56001": {"1"},
				},
			}
			if test.state != "" {
				provider.devices[readySerial] = test.state
				provider.boot[readySerial] = test.boot
			}
			status, err := testRegistry(t, provider).Device(context.Background(), readySerial)
			if err != nil {
				t.Fatalf("Device() error = %v", err)
			}
			if status != test.want {
				t.Fatalf("Device() = %#v, want %#v", status, test.want)
			}
			if provider.shells() != test.shells {
				t.Fatalf("shell calls = %d, want %d: %v", provider.shells(), test.shells, provider.calls)
			}
		})
	}
}

// An unreachable server must not read as "absent": the publisher would take
// that as a converged unpublish.
func TestDeviceReturnsErrorWhenProviderIsUnreachable(t *testing.T) {
	provider := &fakeProvider{t: t, down: true}
	status, err := testRegistry(t, provider).Device(context.Background(), readySerial)
	if !errors.Is(err, adb.ErrUnavailable) {
		t.Fatalf("Device() error = %v, want adb.ErrUnavailable", err)
	}
	if status != (publication.DeviceStatus{}) {
		t.Fatalf("Device() status = %#v alongside an error", status)
	}
}

func TestDeviceReturnsErrorWhenBootStateCannotBeRead(t *testing.T) {
	provider := &fakeProvider{t: t, devices: map[string]string{readySerial: "device"}}
	registry, err := New(flakyShell{Client: providerClient(t, provider)})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	if _, err := registry.Device(
		context.Background(),
		readySerial,
	); !errors.Is(err, adb.ErrDeviceState) {
		t.Fatalf("Device() error = %v, want adb.ErrDeviceState", err)
	}
}

// flakyShell lists the device as online and then loses it before the shell,
// the race between `adb devices` and `adb shell`.
type flakyShell struct {
	*adb.Client
}

func (flakyShell) Shell(context.Context, int, ...string) (string, error) {
	return "", adb.ErrDeviceState
}

func TestDeviceRejectsSerialsBeforeRunningADB(t *testing.T) {
	for _, serial := range []string{
		"",
		"127.0.0.1",
		"127.0.0.1:5555",
		"127.0.0.1:056000",
		"127.0.0.1:+56000",
		"10.0.0.5:56000",
		"localhost:56000",
		"127.0.0.1:56000 shell reboot",
		"127.0.0.1:56000;reboot",
		"[::1]:56000",
	} {
		t.Run(serial, func(t *testing.T) {
			provider := &fakeProvider{t: t, devices: map[string]string{}}
			_, err := testRegistry(t, provider).Device(context.Background(), serial)
			if !errors.Is(err, ErrInvalidSerial) {
				t.Fatalf("Device(%q) error = %v, want ErrInvalidSerial", serial, err)
			}
			if len(provider.calls) != 0 {
				t.Fatalf("Device(%q) ran adb: %v", serial, provider.calls)
			}
		})
	}
}

func TestNewRejectsMissingTransport(t *testing.T) {
	if _, err := New(nil); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("New(nil) error = %v", err)
	}
}

// The publisher logic is unchanged; only the registry differs. Publish waits
// for boot_completed, unpublish waits until 5038 no longer lists the serial.
func TestPublisherConvergesOnTheProviderServer(t *testing.T) {
	provider := &fakeProvider{
		t:       t,
		devices: map[string]string{},
		boot:    map[string][]string{readySerial: {"", "0", "1"}},
	}
	client := providerClient(t, provider)
	registry, err := New(client)
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	publisher, err := publication.NewPublisher(publication.PublisherConfig{
		ConvergenceTimeout: 5 * time.Second,
		PollInterval:       time.Millisecond,
	}, client, registry)
	if err != nil {
		t.Fatalf("NewPublisher() error = %v", err)
	}
	status, err := publisher.Publish(context.Background(), 56000, readySerial)
	if err != nil || !status.Present || !status.Ready {
		t.Fatalf("Publish() = %#v, %v", status, err)
	}
	if provider.shells() != 3 {
		t.Fatalf("Publish() returned after %d boot reads, want 3", provider.shells())
	}
	status, err = publisher.Unpublish(context.Background(), 56000, readySerial)
	if err != nil || status.Present {
		t.Fatalf("Unpublish() = %#v, %v", status, err)
	}
}
