package adb

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os/exec"
	"strconv"
	"strings"
)

const defaultExecutable = "/usr/bin/adb"

var (
	ErrInvalidConfig   = errors.New("invalid ADB configuration")
	ErrUnavailable     = errors.New("ADB server unavailable")
	ErrCommand         = errors.New("ADB command failed")
	ErrDeviceState     = errors.New("ADB device is not online")
	ErrAndroidNotReady = errors.New("Android is not ready")
)

type CommandRunner interface {
	Run(context.Context, string, ...string) ([]byte, error)
}

type ExecRunner struct{}

func (ExecRunner) Run(ctx context.Context, name string, args ...string) ([]byte, error) {
	return exec.CommandContext(ctx, name, args...).CombinedOutput()
}

type Config struct {
	Executable string
	ServerHost string
	ServerPort int
	TargetHost string
	PortMin    int
	PortMax    int
}

type Client struct {
	executable string
	serverHost string
	serverPort int
	targetHost string
	portMin    int
	portMax    int
	runner     CommandRunner
}

func NewClient(config Config, runner CommandRunner) (*Client, error) {
	if config.Executable == "" {
		config.Executable = defaultExecutable
	}
	if runner == nil ||
		!strings.HasPrefix(config.Executable, "/") ||
		!isLoopbackLiteral(config.ServerHost) ||
		!isLoopbackLiteral(config.TargetHost) ||
		config.ServerPort < 1024 ||
		config.ServerPort > 65535 ||
		config.PortMin < 1024 ||
		config.PortMax > 65535 ||
		config.PortMin > config.PortMax {
		return nil, ErrInvalidConfig
	}
	return &Client{
		executable: config.Executable,
		serverHost: config.ServerHost,
		serverPort: config.ServerPort,
		targetHost: config.TargetHost,
		portMin:    config.PortMin,
		portMax:    config.PortMax,
		runner:     runner,
	}, nil
}

func (client *Client) Connect(ctx context.Context, adbPort int) (string, error) {
	endpoint, err := client.endpoint(adbPort)
	if err != nil {
		return "", err
	}
	output, err := client.run(ctx, "connect", endpoint)
	if err != nil {
		return "", err
	}
	detail := strings.TrimSpace(string(output))
	lower := strings.ToLower(detail)
	if !strings.Contains(lower, "connected to "+strings.ToLower(endpoint)) &&
		!strings.Contains(lower, "already connected to "+strings.ToLower(endpoint)) {
		return "", fmt.Errorf("%w: connect response %q", ErrCommand, truncate(detail))
	}
	return endpoint, nil
}

func (client *Client) Disconnect(ctx context.Context, adbPort int) error {
	endpoint, err := client.endpoint(adbPort)
	if err != nil {
		return err
	}
	output, err := client.run(ctx, "disconnect", endpoint)
	if err != nil {
		if errors.Is(err, ErrCommand) &&
			strings.Contains(strings.ToLower(err.Error()), "no such device") {
			return nil
		}
		return err
	}
	detail := strings.ToLower(strings.TrimSpace(string(output)))
	if detail != "" &&
		!strings.Contains(detail, "disconnected") &&
		!strings.Contains(detail, "no such device") {
		return fmt.Errorf("%w: disconnect response %q", ErrCommand, truncate(detail))
	}
	return nil
}

func (client *Client) State(ctx context.Context, adbPort int) (string, error) {
	endpoint, err := client.endpoint(adbPort)
	if err != nil {
		return "", err
	}
	output, err := client.run(ctx, "-s", endpoint, "get-state")
	if err != nil {
		return "", err
	}
	state := strings.TrimSpace(string(output))
	if state != "device" {
		return state, fmt.Errorf("%w: %s is %q", ErrDeviceState, endpoint, truncate(state))
	}
	return state, nil
}

func (client *Client) Shell(
	ctx context.Context,
	adbPort int,
	command ...string,
) (string, error) {
	if len(command) == 0 {
		return "", ErrInvalidConfig
	}
	endpoint, err := client.endpoint(adbPort)
	if err != nil {
		return "", err
	}
	args := append([]string{"-s", endpoint, "shell"}, command...)
	output, err := client.run(ctx, args...)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(output)), nil
}

// Devices lists every device the adb server knows as serial → state
// ("device", "offline", "unauthorized", …), from `adb devices`.
func (client *Client) Devices(ctx context.Context) (map[string]string, error) {
	output, err := client.run(ctx, "devices")
	if err != nil {
		return nil, err
	}
	return parseDevices(string(output)), nil
}

func parseDevices(output string) map[string]string {
	devices := map[string]string{}
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if line == "" ||
			strings.HasPrefix(line, "List of devices") ||
			strings.HasPrefix(line, "*") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		devices[fields[0]] = strings.Join(fields[1:], " ")
	}
	return devices
}

func (client *Client) Endpoint(adbPort int) (string, error) {
	return client.endpoint(adbPort)
}

func (client *Client) endpoint(adbPort int) (string, error) {
	if adbPort < client.portMin || adbPort > client.portMax {
		return "", fmt.Errorf("%w: ADB port is outside the configured pool", ErrInvalidConfig)
	}
	return net.JoinHostPort(client.targetHost, strconv.Itoa(adbPort)), nil
}

func (client *Client) run(ctx context.Context, args ...string) ([]byte, error) {
	prefix := []string{
		"-H",
		client.serverHost,
		"-P",
		strconv.Itoa(client.serverPort),
	}
	output, err := client.runner.Run(
		ctx,
		client.executable,
		append(prefix, args...)...,
	)
	if err == nil {
		return output, nil
	}
	detail := truncate(strings.TrimSpace(string(output)))
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return nil, err
	}
	lower := strings.ToLower(detail)
	if strings.Contains(lower, "device offline") ||
		strings.Contains(lower, "device unauthorized") ||
		strings.Contains(lower, "no devices/emulators found") {
		return nil, fmt.Errorf("%w: %s", ErrDeviceState, detail)
	}
	if strings.Contains(lower, "cannot connect to daemon") ||
		strings.Contains(lower, "failed to connect") ||
		strings.Contains(lower, "connection refused") {
		return nil, fmt.Errorf("%w: %s: %v", ErrUnavailable, detail, err)
	}
	return nil, fmt.Errorf("%w: %s: %v", ErrCommand, detail, err)
}

func isLoopbackLiteral(value string) bool {
	ip := net.ParseIP(value)
	return ip != nil && ip.IsLoopback()
}

func truncate(value string) string {
	if len(value) > 1024 {
		return value[:1024]
	}
	return value
}
