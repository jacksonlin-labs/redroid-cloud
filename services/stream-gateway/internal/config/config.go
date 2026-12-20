package config

import (
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Listen            string
	ICEUDPPort        int
	PublicIP          string
	BridgeURL         string
	BridgeStreamKey   string
	MaxSessions       int
	PostTimeout       time.Duration
	ICETimeout        time.Duration
	DisconnectTimeout time.Duration
}

func FromEnv(environ []string) (Config, error) {
	env := map[string]string{}
	for _, entry := range environ {
		key, value, ok := strings.Cut(entry, "=")
		if ok {
			env[key] = value
		}
	}
	required := func(name string) (string, error) {
		value := strings.TrimSpace(env[name])
		if value == "" {
			return "", fmt.Errorf("%s is required", name)
		}
		return value, nil
	}
	listen, err := required("STREAM_GATEWAY_LISTEN")
	if err != nil {
		return Config{}, err
	}
	if _, _, err := net.SplitHostPort(listen); err != nil {
		return Config{}, fmt.Errorf("STREAM_GATEWAY_LISTEN: %w", err)
	}
	portText, err := required("STREAM_GATEWAY_ICE_UDP_PORT")
	if err != nil {
		return Config{}, err
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 {
		return Config{}, fmt.Errorf("STREAM_GATEWAY_ICE_UDP_PORT must be a port")
	}
	publicIP, err := required("STREAM_GATEWAY_PUBLIC_IP")
	if err != nil {
		return Config{}, err
	}
	if net.ParseIP(publicIP) == nil {
		return Config{}, fmt.Errorf("STREAM_GATEWAY_PUBLIC_IP is not an IP address")
	}
	bridgeURL, err := required("STREAM_GATEWAY_BRIDGE_URL")
	if err != nil {
		return Config{}, err
	}
	parsed, err := url.Parse(bridgeURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return Config{}, fmt.Errorf("STREAM_GATEWAY_BRIDGE_URL must be an http(s) URL")
	}
	key, err := required("STREAM_GATEWAY_BRIDGE_STREAM_KEY")
	if err != nil {
		return Config{}, err
	}
	if len(key) < 32 {
		return Config{}, fmt.Errorf("STREAM_GATEWAY_BRIDGE_STREAM_KEY must be at least 32 characters")
	}
	maxText, err := required("STREAM_GATEWAY_MAX_SESSIONS")
	if err != nil {
		return Config{}, err
	}
	maxSessions, err := strconv.Atoi(maxText)
	if err != nil || maxSessions < 1 || maxSessions > 32 {
		return Config{}, fmt.Errorf("STREAM_GATEWAY_MAX_SESSIONS must be from 1 to 32")
	}
	return Config{
		Listen:            listen,
		ICEUDPPort:        port,
		PublicIP:          publicIP,
		BridgeURL:         bridgeURL,
		BridgeStreamKey:   key,
		MaxSessions:       maxSessions,
		PostTimeout:       10 * time.Second,
		ICETimeout:        15 * time.Second,
		DisconnectTimeout: 10 * time.Second,
	}, nil
}
