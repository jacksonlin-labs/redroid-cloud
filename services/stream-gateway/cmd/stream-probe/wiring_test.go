package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDeploymentWiring(t *testing.T) {
	root := repoRoot(t)
	unit := readRepo(t, root, "deployment/platform/redroid-cloud-stream-gateway.service")
	for _, text := range []string{
		"IPAddressDeny=any",
		"IPAddressAllow=localhost",
		// The LAN CIDR is host-specific: scripts/install/host-dropins.sh writes it
		// into redroid-cloud-stream-gateway.service.d/10-host.conf.
		"redroid-cloud-stream-gateway.service.d/10-host.conf",
		"RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX",
		"EnvironmentFile=/etc/redroid-cloud/stream-gateway.env",
		"/opt/redroid-cloud/current/services/stream-gateway/stream-gateway-linux-amd64",
		"User=redroid-cloud-stream",
	} {
		if !strings.Contains(unit, text) {
			t.Errorf("unit missing %s", text)
		}
	}
	env := readRepo(t, root, "deployment/platform/stream-gateway.env.example")
	for _, text := range []string{
		"STREAM_GATEWAY_LISTEN=127.0.0.1:3200",
		"STREAM_GATEWAY_ICE_UDP_PORT=40000",
		"STREAM_GATEWAY_PUBLIC_IP=",
		"STREAM_GATEWAY_BRIDGE_URL=http://127.0.0.1:3100",
		"STREAM_GATEWAY_BRIDGE_STREAM_KEY",
		"STREAM_GATEWAY_MAX_SESSIONS=8",
	} {
		if !strings.Contains(env, text) {
			t.Errorf("env missing %s", text)
		}
	}
	docker := readRepo(t, root, "services/stream-gateway/Dockerfile.build")
	// MB-T14: Opus needs cgo + libopus, linked statically so the host needs
	// nothing installed; the opus-tagged tests run inside the build.
	for _, text := range []string{"libopus-dev", `go test -tags "opus`, `go build -trimpath -tags "opus`, `-extldflags "-static -lm"`} {
		if !strings.Contains(docker, text) {
			t.Fatalf("Dockerfile.build missing %s:\n%s", text, docker)
		}
	}
	pack := readRepo(t, root, "scripts/release/pack.sh")
	for _, text := range []string{
		"third_party/scrcpy",
		"services/stream-gateway",
		"stream-gateway-linux-amd64",
		"Dockerfile.build",
		"RC_STREAM_GATEWAY_BIN",
	} {
		if !strings.Contains(pack, text) {
			t.Errorf("pack.sh missing %s", text)
		}
	}
	location := "location /stream/v1/ {"
	// The template, plus any deployment's own site file next to it
	// (redroid-cloud.<host>.nginx.conf), which only some checkouts carry.
	sites, err := filepath.Glob(filepath.Join(root, "deployment/platform/redroid-cloud.*.nginx.conf"))
	if err != nil {
		t.Fatal(err)
	}
	names := []string{"deployment/platform/redroid-cloud.nginx.conf"}
	for _, site := range sites {
		if rel, _ := filepath.Rel(root, site); rel != names[0] {
			names = append(names, rel)
		}
	}
	for _, name := range names {
		conf := readRepo(t, root, name)
		if strings.Count(conf, location) != 1 {
			t.Errorf("%s location count = %d", name, strings.Count(conf, location))
		}
		if !strings.Contains(conf, "proxy_pass http://127.0.0.1:3200;") ||
			!strings.Contains(conf, "limit_req zone=redroid_cloud_api burst=60 nodelay;") ||
			!strings.Contains(conf, "client_max_body_size 64k;") ||
			!strings.Contains(conf, "proxy_read_timeout 20s;") {
			t.Errorf("%s stream location is incomplete", name)
		}
		if strings.Count(conf, "location /api/") != 1 || strings.Count(conf, "proxy_pass http://127.0.0.1:3000;") < 1 {
			t.Errorf("%s changed an existing proxy", name)
		}
	}
}

func repoRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Clean(filepath.Join(dir, "../../../.."))
}

func readRepo(t *testing.T, root, name string) string {
	t.Helper()
	body, err := os.ReadFile(filepath.Join(root, name))
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}
