package proxycheck

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestCheckRejectsAProfileItCannotProbe(t *testing.T) {
	checker := NewChecker("", time.Second)
	for _, request := range []Request{
		{Mode: "pac", Host: "proxy.internal", Port: 8080},
		{Mode: "http", Host: "  ", Port: 8080},
		{Mode: "socks5", Host: "proxy.internal", Port: 0},
	} {
		if _, err := checker.Check(context.Background(), request); err == nil {
			t.Fatalf("Check(%#v) accepted an unusable request", request)
		}
	}
}

// A profile pointing at nothing is the common case after a proxy moves, and it
// has to come back as a result rather than as a transport error - the console
// shows the reason next to the button.
func TestCheckReportsAnUpstreamThatIsNotThere(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("Listen() error = %v", err)
	}
	address := listener.Addr().(*net.TCPAddr)
	port := address.Port
	listener.Close()

	checker := NewChecker("", time.Second)
	result, err := checker.Check(context.Background(), Request{
		Mode: "http", Host: "127.0.0.1", Port: port,
	})
	if err != nil {
		t.Fatalf("Check() error = %v", err)
	}
	if result.Reachable || result.Failure != FailureProxyUnreachable {
		t.Fatalf("result = %#v", result)
	}
	if result.Target != DefaultTarget {
		t.Fatalf("target = %q", result.Target)
	}
}

// A proxy that answers and says no is a different fault from a proxy that is
// down, and conflating them sends the operator to the wrong place.
func TestCheckSeparatesARejectionFromAnOutage(t *testing.T) {
	proxy := startProxy(t, func(conn net.Conn) {
		buffer := make([]byte, 256)
		_, _ = conn.Read(buffer)
		_, _ = conn.Write([]byte("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n"))
		conn.Close()
	})

	checker := NewChecker("", time.Second)
	result, err := checker.Check(context.Background(), Request{
		Mode: "http", Host: proxy.host, Port: proxy.port,
	})
	if err != nil {
		t.Fatalf("Check() error = %v", err)
	}
	if result.Reachable || result.Failure != FailureProxyRejected {
		t.Fatalf("result = %#v", result)
	}
	if !strings.Contains(result.Detail, "407") {
		t.Fatalf("detail = %q", result.Detail)
	}
}

// The profile model carries no credentials, so a SOCKS5 upstream that demands
// them can never work and has to say so instead of timing out.
func TestCheckReportsASocks5UpstreamThatDemandsAuthentication(t *testing.T) {
	proxy := startProxy(t, func(conn net.Conn) {
		greeting := make([]byte, 3)
		_ = readFull(conn, greeting)
		_, _ = conn.Write([]byte{0x05, 0x02})
		conn.Close()
	})

	checker := NewChecker("", time.Second)
	result, err := checker.Check(context.Background(), Request{
		Mode: "socks5", Host: proxy.host, Port: proxy.port,
	})
	if err != nil {
		t.Fatalf("Check() error = %v", err)
	}
	if result.Reachable || result.Failure != FailureProxyRejected {
		t.Fatalf("result = %#v", result)
	}
}

// The probe hands the hostname to the proxy rather than resolving it here: on
// this LAN every reachable UDP resolver returns poisoned answers, so a locally
// resolved probe would be testing the wrong path.
func TestSocks5ConnectAsksTheProxyToResolveTheTarget(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	requested := make(chan []byte, 1)
	go func() {
		greeting := make([]byte, 3)
		_ = readFull(server, greeting)
		_, _ = server.Write([]byte{0x05, 0x00})
		header := make([]byte, 5)
		_ = readFull(server, header)
		rest := make([]byte, int(header[4])+2)
		_ = readFull(server, rest)
		requested <- append(header, rest...)
		// Success, with an IPv4 bound address the client has to drain.
		_, _ = server.Write([]byte{0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
	}()

	if err := socks5Connect(client, "www.example.com:443"); err != nil {
		t.Fatalf("socks5Connect() error = %v", err)
	}
	payload := <-requested
	if payload[3] != 0x03 {
		t.Fatalf("address type = 0x%02x, want domain", payload[3])
	}
	host := string(payload[5 : 5+payload[4]])
	if host != "www.example.com" {
		t.Fatalf("host = %q", host)
	}
	port := int(payload[len(payload)-2])<<8 | int(payload[len(payload)-1])
	if port != 443 {
		t.Fatalf("port = %d", port)
	}
}

// The status line has to be read without buffering past the blank line: the
// caller starts a TLS handshake on this same connection, and a bufio.Reader
// would eat the server hello.
func TestHTTPConnectLeavesTheTunnelBytesForTheCaller(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	go func() {
		buffer := make([]byte, 128)
		_, _ = server.Read(buffer)
		_, _ = server.Write([]byte(
			"HTTP/1.1 200 Connection established\r\nVia: test\r\n\r\ntunnel",
		))
	}()

	if err := httpConnect(client, "www.example.com:443"); err != nil {
		t.Fatalf("httpConnect() error = %v", err)
	}
	remaining := make([]byte, len("tunnel"))
	if err := readFull(client, remaining); err != nil {
		t.Fatalf("readFull() error = %v", err)
	}
	if string(remaining) != "tunnel" {
		t.Fatalf("remaining = %q", remaining)
	}
}

type fakeProxy struct {
	host string
	port int
}

func startProxy(t *testing.T, handle func(net.Conn)) fakeProxy {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("Listen() error = %v", err)
	}
	t.Cleanup(func() { listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go handle(conn)
		}
	}()
	address := listener.Addr().String()
	host, portText, _ := net.SplitHostPort(address)
	port, _ := strconv.Atoi(portText)
	return fakeProxy{host: host, port: port}
}

// A reachable upstream also reports which public address its traffic leaves
// from, asked of the egress target through the same path.
func TestCheckReportsTheEgressAddressOfAReachableUpstream(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(
		func(writer http.ResponseWriter, request *http.Request) {
			if request.URL.Path != "/json" {
				http.NotFound(writer, request)
				return
			}
			writer.Header().Set("Content-Type", "application/json")
			_, _ = writer.Write([]byte(`{"ip":"203.0.113.7","city":"Tokyo",` +
				`"region":"Tokyo","country":"JP","loc":"35.6,139.7",` +
				`"org":"AS64500 Example","timezone":"Asia/Tokyo","readme":"x"}`))
		},
	))
	defer server.Close()

	checker := testChecker(server, time.Second)
	result, err := checker.Check(context.Background(), Request{Mode: "none"})
	if err != nil {
		t.Fatalf("Check() error = %v", err)
	}
	if !result.Reachable || result.Egress == nil {
		t.Fatalf("result = %#v", result)
	}
	if result.Egress.IP != "203.0.113.7" || result.Egress.Country != "JP" ||
		result.Egress.Org != "AS64500 Example" {
		t.Fatalf("egress = %#v", result.Egress)
	}
	if result.EgressDetail != "" {
		t.Fatalf("egressDetail = %q", result.EgressDetail)
	}
}

// The lookup is a courtesy on top of the probe: when it fails the upstream is
// still reachable, and the reason is reported beside it.
func TestCheckKeepsAReachableUpstreamWhenTheEgressLookupFails(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(
		func(writer http.ResponseWriter, _ *http.Request) {
			http.Error(writer, "rate limited", http.StatusTooManyRequests)
		},
	))
	defer server.Close()

	checker := testChecker(server, time.Second)
	result, err := checker.Check(context.Background(), Request{Mode: "none"})
	if err != nil {
		t.Fatalf("Check() error = %v", err)
	}
	if !result.Reachable || result.Egress != nil {
		t.Fatalf("result = %#v", result)
	}
	if !strings.Contains(result.EgressDetail, "429") {
		t.Fatalf("egressDetail = %q", result.EgressDetail)
	}
}

// testChecker routes every dial to server and trusts its certificate under
// the names the checker asks for.
func testChecker(server *httptest.Server, timeout time.Duration) *Checker {
	checker := NewChecker("", timeout)
	address := server.Listener.Addr().String()
	checker.dial = func(ctx context.Context, _ string) (net.Conn, error) {
		var dialer net.Dialer
		return dialer.DialContext(ctx, "tcp", address)
	}
	pool := x509.NewCertPool()
	pool.AddCert(server.Certificate())
	checker.tlsConfig = func(string) *tls.Config {
		return &tls.Config{RootCAs: pool, ServerName: "example.com"}
	}
	return checker
}
