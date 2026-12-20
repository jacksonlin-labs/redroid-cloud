package adb

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

type commandCall struct {
	name string
	args []string
}

type commandResult struct {
	output string
	err    error
}

type scriptedRunner struct {
	calls   []commandCall
	results []commandResult
}

func (runner *scriptedRunner) Run(
	_ context.Context,
	name string,
	args ...string,
) ([]byte, error) {
	runner.calls = append(runner.calls, commandCall{
		name: name,
		args: append([]string{}, args...),
	})
	if len(runner.results) == 0 {
		return nil, nil
	}
	result := runner.results[0]
	runner.results = runner.results[1:]
	return []byte(result.output), result.err
}

func testClient(t *testing.T, runner CommandRunner) *Client {
	t.Helper()
	client, err := NewClient(Config{
		Executable: "/opt/android/platform-tools/adb",
		ServerHost: "127.0.0.1",
		ServerPort: 5039,
		TargetHost: "127.0.0.1",
		PortMin:    56000,
		PortMax:    56099,
	}, runner)
	if err != nil {
		t.Fatalf("NewClient() error = %v", err)
	}
	return client
}

func TestClientUsesDedicatedLoopbackServerAndPortPool(t *testing.T) {
	runner := &scriptedRunner{results: []commandResult{
		{output: "connected to 127.0.0.1:56000\n"},
		{output: "device\n"},
		{output: "1\n"},
		{output: "disconnected 127.0.0.1:56000\n"},
	}}
	client := testClient(t, runner)
	endpoint, err := client.Connect(context.Background(), 56000)
	if err != nil || endpoint != "127.0.0.1:56000" {
		t.Fatalf("Connect() = %q, %v", endpoint, err)
	}
	if state, err := client.State(
		context.Background(),
		56000,
	); err != nil || state != "device" {
		t.Fatalf("State() = %q, %v", state, err)
	}
	if value, err := client.Shell(
		context.Background(),
		56000,
		"getprop",
		"sys.boot_completed",
	); err != nil || value != "1" {
		t.Fatalf("Shell() = %q, %v", value, err)
	}
	if err := client.Disconnect(context.Background(), 56000); err != nil {
		t.Fatalf("Disconnect() error = %v", err)
	}
	prefix := []string{"-H", "127.0.0.1", "-P", "5039"}
	expected := []commandCall{
		{
			name: "/opt/android/platform-tools/adb",
			args: append(append([]string{}, prefix...), "connect", "127.0.0.1:56000"),
		},
		{
			name: "/opt/android/platform-tools/adb",
			args: append(append([]string{}, prefix...), "-s", "127.0.0.1:56000", "get-state"),
		},
		{
			name: "/opt/android/platform-tools/adb",
			args: append(
				append([]string{}, prefix...),
				"-s",
				"127.0.0.1:56000",
				"shell",
				"getprop",
				"sys.boot_completed",
			),
		},
		{
			name: "/opt/android/platform-tools/adb",
			args: append(append([]string{}, prefix...), "disconnect", "127.0.0.1:56000"),
		},
	}
	if !reflect.DeepEqual(runner.calls, expected) {
		t.Fatalf("calls = %#v, want %#v", runner.calls, expected)
	}
}

func TestDisconnectIsIdempotentWhenDeviceWasNeverPublished(t *testing.T) {
	runner := &scriptedRunner{results: []commandResult{{
		output: "error: no such device '127.0.0.1:56000'\n",
		err:    errors.New("exit status 1"),
	}}}
	client := testClient(t, runner)

	if err := client.Disconnect(context.Background(), 56000); err != nil {
		t.Fatalf("Disconnect() error = %v", err)
	}
}

func TestClientRejectsNonLoopbackAndOutOfPoolTargets(t *testing.T) {
	if _, err := NewClient(Config{
		Executable: "/usr/bin/adb",
		ServerHost: "0.0.0.0",
		ServerPort: 5039,
		TargetHost: "127.0.0.1",
		PortMin:    56000,
		PortMax:    56099,
	}, &scriptedRunner{}); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("NewClient() error = %v", err)
	}
	runner := &scriptedRunner{}
	client := testClient(t, runner)
	if _, err := client.Connect(
		context.Background(),
		5555,
	); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("Connect(outside pool) error = %v", err)
	}
	if len(runner.calls) != 0 {
		t.Fatalf("invalid target executed ADB: %#v", runner.calls)
	}
}

func TestClientClassifiesServerAndDeviceFailures(t *testing.T) {
	runner := &scriptedRunner{results: []commandResult{
		{
			output: "cannot connect to daemon at tcp:5039: Connection refused",
			err:    errors.New("exit status 1"),
		},
		{
			output: "error: device unauthorized",
			err:    errors.New("exit status 1"),
		},
	}}
	client := testClient(t, runner)
	if _, err := client.Connect(
		context.Background(),
		56000,
	); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("Connect() error = %v", err)
	}
	if _, err := client.State(
		context.Background(),
		56000,
	); !errors.Is(err, ErrDeviceState) {
		t.Fatalf("State() error = %v", err)
	}
}

func TestDevicesParsesStatesFromTheProviderServer(t *testing.T) {
	runner := &scriptedRunner{results: []commandResult{{output: "* daemon not running; starting now at tcp:5039\n" +
		"* daemon started successfully\n" +
		"List of devices attached\n" +
		"127.0.0.1:56000\tdevice\n" +
		"127.0.0.1:56001\toffline\n" +
		"127.0.0.1:56002\tunauthorized\n\n"}}}
	devices, err := testClient(t, runner).Devices(context.Background())
	if err != nil {
		t.Fatalf("Devices() error = %v", err)
	}
	want := map[string]string{
		"127.0.0.1:56000": "device",
		"127.0.0.1:56001": "offline",
		"127.0.0.1:56002": "unauthorized",
	}
	if !reflect.DeepEqual(devices, want) {
		t.Fatalf("Devices() = %#v, want %#v", devices, want)
	}
	if !reflect.DeepEqual(runner.calls[0].args, []string{"-H", "127.0.0.1", "-P", "5039", "devices"}) {
		t.Fatalf("Devices() args = %#v", runner.calls[0].args)
	}
}
