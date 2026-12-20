// Package proxycheck answers one question about a network profile: does this
// upstream actually carry traffic out of here, right now.
//
// The check runs from the Controller host, which is the same host the proxy
// router runs on, so what it measures is the path an instance's traffic takes
// once the router has picked this outbound. It does not prove that any
// particular instance is using the profile - that needs a rebuild, because the
// static IP and DNS are decided at boot.
//
// It deliberately terminates TLS against the probe target instead of stopping
// at the TCP connect. A proxy that accepts connections and then drops or
// intercepts them is exactly the failure an operator is trying to find, and a
// bare dial reports it as healthy.
package proxycheck

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Stable failure codes. The console maps them to Chinese copy; they are not
// free text, so a new failure mode has to be named here rather than leaking a
// Go error string into the UI.
const (
	FailureInvalidRequest    = "INVALID_REQUEST"
	FailureProxyUnreachable  = "PROXY_UNREACHABLE"
	FailureProxyRejected     = "PROXY_REJECTED"
	FailureTargetUnreachable = "TARGET_UNREACHABLE"
	FailureHandshakeFailed   = "HANDSHAKE_FAILED"
	FailureTimedOut          = "TIMED_OUT"
)

// DefaultTarget is a host that answers 204 over TLS and is reachable from both
// sides of the Great Firewall, so a failure means the path is broken rather
// than that the probe picked an unlucky destination.
const DefaultTarget = "www.gstatic.com:443"

// DefaultTimeout keeps a dead upstream from holding the console's button in a
// spinner. Five seconds is long enough for a cross-region proxy handshake.
const DefaultTimeout = 5 * time.Second

// DefaultEgressTarget answers `GET /json` with the caller's public address and
// where it geolocates - the same answer `curl ipinfo.io` prints. Asking it
// through the profile's upstream shows the operator which exit the profile
// actually lands on, which a bare reachability check cannot.
const DefaultEgressTarget = "ipinfo.io:443"

// maxEgressBody bounds what the lookup reads; the real answer is a few hundred
// bytes.
const maxEgressBody = 64 << 10

type Request struct {
	Mode string
	Host string
	Port int
}

type Result struct {
	Reachable bool   `json:"reachable"`
	LatencyMS int64  `json:"latencyMs"`
	Target    string `json:"target"`
	Failure   string `json:"failure,omitempty"`
	Detail    string `json:"detail,omitempty"`
	// Egress is set only when the probe succeeded and the address lookup
	// answered; EgressDetail explains a lookup that did not. A failed lookup
	// never turns a reachable upstream into an unreachable one.
	Egress       *Egress `json:"egress,omitempty"`
	EgressDetail string  `json:"egressDetail,omitempty"`
}

// Egress is the subset of ipinfo.io's answer the console shows. Every field
// but IP is optional: the free tier omits some of them for some addresses.
type Egress struct {
	IP       string `json:"ip"`
	Hostname string `json:"hostname,omitempty"`
	City     string `json:"city,omitempty"`
	Region   string `json:"region,omitempty"`
	Country  string `json:"country,omitempty"`
	Location string `json:"loc,omitempty"`
	Org      string `json:"org,omitempty"`
	Postal   string `json:"postal,omitempty"`
	Timezone string `json:"timezone,omitempty"`
}

type Checker struct {
	target       string
	egressTarget string
	timeout      time.Duration
	dial         func(ctx context.Context, address string) (net.Conn, error)
	tlsConfig    func(serverName string) *tls.Config
}

func NewChecker(target string, timeout time.Duration) *Checker {
	if strings.TrimSpace(target) == "" {
		target = DefaultTarget
	}
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	dialer := &net.Dialer{}
	return &Checker{
		target:       target,
		egressTarget: DefaultEgressTarget,
		timeout:      timeout,
		dial: func(ctx context.Context, address string) (net.Conn, error) {
			return dialer.DialContext(ctx, "tcp", address)
		},
		tlsConfig: func(serverName string) *tls.Config {
			return &tls.Config{ServerName: serverName}
		},
	}
}

// Check never returns an error for an unreachable upstream: "this profile does
// not work" is the answer the caller asked for, not a failure of the call. Only
// a malformed request comes back as an error.
func (checker *Checker) Check(ctx context.Context, request Request) (Result, error) {
	if err := validate(request); err != nil {
		return Result{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, checker.timeout)
	defer cancel()
	started := time.Now()
	result := Result{Target: checker.target}
	conn, failure, detail := checker.connect(ctx, request, checker.target)
	if conn == nil {
		result.Failure = failure
		result.Detail = detail
		result.LatencyMS = time.Since(started).Milliseconds()
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			result.Failure = FailureTimedOut
		}
		return result, nil
	}
	defer conn.Close()
	host, _, _ := net.SplitHostPort(checker.target)
	tlsConn := tls.Client(conn, checker.tlsConfig(host))
	if err := tlsConn.HandshakeContext(ctx); err != nil {
		result.Failure = FailureHandshakeFailed
		result.Detail = err.Error()
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			result.Failure = FailureTimedOut
		}
		result.LatencyMS = time.Since(started).Milliseconds()
		return result, nil
	}
	result.Reachable = true
	result.LatencyMS = time.Since(started).Milliseconds()
	// The lookup gets a budget of its own: the probe may have used most of
	// the first one on a slow cross-region handshake, and that is exactly the
	// upstream whose exit the operator wants to see.
	lookupCtx, lookupCancel := context.WithTimeout(
		context.WithoutCancel(ctx),
		checker.timeout,
	)
	defer lookupCancel()
	egress, err := checker.lookupEgress(lookupCtx, request)
	if err != nil {
		result.EgressDetail = err.Error()
	} else {
		result.Egress = egress
	}
	return result, nil
}

// lookupEgress asks the egress target, through the same upstream, which
// public address the request arrived from.
func (checker *Checker) lookupEgress(
	ctx context.Context,
	request Request,
) (*Egress, error) {
	conn, _, detail := checker.connect(ctx, request, checker.egressTarget)
	if conn == nil {
		return nil, fmt.Errorf("出口 IP 查询失败：%s", detail)
	}
	defer conn.Close()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	host, _, _ := net.SplitHostPort(checker.egressTarget)
	tlsConn := tls.Client(conn, checker.tlsConfig(host))
	if err := tlsConn.HandshakeContext(ctx); err != nil {
		return nil, fmt.Errorf("出口 IP 查询失败：%v", err)
	}
	httpRequest, err := http.NewRequestWithContext(
		ctx, http.MethodGet, "https://"+host+"/json", nil,
	)
	if err != nil {
		return nil, err
	}
	httpRequest.Header.Set("Accept", "application/json")
	httpRequest.Header.Set("User-Agent", "curl/8")
	httpRequest.Close = true
	if err := httpRequest.Write(tlsConn); err != nil {
		return nil, fmt.Errorf("出口 IP 查询失败：%v", err)
	}
	response, err := http.ReadResponse(bufio.NewReader(tlsConn), httpRequest)
	if err != nil {
		return nil, fmt.Errorf("出口 IP 查询失败：%v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("出口 IP 查询失败：HTTP %d", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxEgressBody))
	if err != nil {
		return nil, fmt.Errorf("出口 IP 查询失败：%v", err)
	}
	var egress Egress
	if err := json.Unmarshal(body, &egress); err != nil ||
		net.ParseIP(egress.IP) == nil {
		return nil, errors.New("出口 IP 查询返回了无法解析的内容")
	}
	return &egress, nil
}

// connect returns a connection carrying traffic to target, or the failure
// code that explains why there is none.
func (checker *Checker) connect(
	ctx context.Context,
	request Request,
	target string,
) (net.Conn, string, string) {
	if request.Mode == "none" {
		conn, err := checker.dial(ctx, target)
		if err != nil {
			return nil, FailureTargetUnreachable, err.Error()
		}
		return conn, "", ""
	}
	address := net.JoinHostPort(request.Host, strconv.Itoa(request.Port))
	conn, err := checker.dial(ctx, address)
	if err != nil {
		return nil, FailureProxyUnreachable, err.Error()
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	var handshakeErr error
	if request.Mode == "http" {
		handshakeErr = httpConnect(conn, target)
	} else {
		handshakeErr = socks5Connect(conn, target)
	}
	if handshakeErr != nil {
		conn.Close()
		var rejected rejectedError
		if errors.As(handshakeErr, &rejected) {
			return nil, FailureProxyRejected, rejected.Error()
		}
		return nil, FailureTargetUnreachable, handshakeErr.Error()
	}
	return conn, "", ""
}

// rejectedError marks the case where the proxy answered and said no, which is a
// different problem from the proxy not being there at all.
type rejectedError struct{ detail string }

func (err rejectedError) Error() string { return err.detail }

func httpConnect(conn net.Conn, target string) error {
	request := "CONNECT " + target + " HTTP/1.1\r\nHost: " + target +
		"\r\nProxy-Connection: close\r\n\r\n"
	if _, err := conn.Write([]byte(request)); err != nil {
		return err
	}
	// The status line is all that matters, and it is short. Reading it byte by
	// byte avoids a bufio.Reader that would swallow the start of the TLS
	// handshake the caller is about to run on this same connection.
	line, err := readLine(conn, 256)
	if err != nil {
		return err
	}
	fields := strings.SplitN(line, " ", 3)
	if len(fields) < 2 || !strings.HasPrefix(fields[0], "HTTP/") {
		return rejectedError{detail: "代理返回了无法解析的响应"}
	}
	if fields[1] != "200" {
		return rejectedError{detail: "代理拒绝了 CONNECT：" + strings.TrimSpace(line)}
	}
	// Drain the remaining headers, again without buffering past the blank line.
	for {
		header, err := readLine(conn, 1024)
		if err != nil {
			return err
		}
		if strings.TrimSpace(header) == "" {
			return nil
		}
	}
}

func readLine(conn net.Conn, limit int) (string, error) {
	buffer := make([]byte, 0, 64)
	single := make([]byte, 1)
	for len(buffer) < limit {
		if _, err := conn.Read(single); err != nil {
			return "", err
		}
		if single[0] == '\n' {
			return strings.TrimSuffix(string(buffer), "\r"), nil
		}
		buffer = append(buffer, single[0])
	}
	return "", rejectedError{detail: "代理的响应行超长"}
}

// socks5Connect performs the no-authentication handshake of RFC 1928. The
// profile model carries no credentials, so the username/password method is not
// offered and a proxy that demands it is reported as a rejection.
func socks5Connect(conn net.Conn, target string) error {
	if _, err := conn.Write([]byte{0x05, 0x01, 0x00}); err != nil {
		return err
	}
	greeting := make([]byte, 2)
	if err := readFull(conn, greeting); err != nil {
		return err
	}
	if greeting[0] != 0x05 {
		return rejectedError{detail: "对端不是 SOCKS5 代理"}
	}
	if greeting[1] != 0x00 {
		return rejectedError{detail: "SOCKS5 代理要求认证，网络配置不携带凭据"}
	}
	host, portText, err := net.SplitHostPort(target)
	if err != nil {
		return err
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		return err
	}
	if len(host) > 255 {
		return rejectedError{detail: "探测目标域名过长"}
	}
	// Address type 0x03 (domain) hands resolution to the proxy, which is the
	// point: every UDP resolver reachable from this LAN is poisoned, so a probe
	// that resolved locally would be testing the wrong thing.
	payload := []byte{0x05, 0x01, 0x00, 0x03, byte(len(host))}
	payload = append(payload, host...)
	payload = append(payload, byte(port>>8), byte(port&0xff))
	if _, err := conn.Write(payload); err != nil {
		return err
	}
	reply := make([]byte, 4)
	if err := readFull(conn, reply); err != nil {
		return err
	}
	if reply[1] != 0x00 {
		return rejectedError{
			detail: fmt.Sprintf("SOCKS5 代理拒绝了连接（REP=0x%02x）", reply[1]),
		}
	}
	// The bound address that follows has to be consumed before TLS starts.
	switch reply[3] {
	case 0x01:
		return readFull(conn, make([]byte, 4+2))
	case 0x04:
		return readFull(conn, make([]byte, 16+2))
	case 0x03:
		length := make([]byte, 1)
		if err := readFull(conn, length); err != nil {
			return err
		}
		return readFull(conn, make([]byte, int(length[0])+2))
	default:
		return rejectedError{detail: "SOCKS5 代理返回了未知的地址类型"}
	}
}

func readFull(conn net.Conn, buffer []byte) error {
	read := 0
	for read < len(buffer) {
		count, err := conn.Read(buffer[read:])
		if err != nil {
			return err
		}
		read += count
	}
	return nil
}

func validate(request Request) error {
	switch request.Mode {
	case "none":
		return nil
	case "http", "socks5":
	default:
		return fmt.Errorf("unsupported proxy mode %q", request.Mode)
	}
	if strings.TrimSpace(request.Host) == "" {
		return errors.New("proxy host is required")
	}
	if request.Port < 1 || request.Port > 65535 {
		return errors.New("proxy port is out of range")
	}
	return nil
}
