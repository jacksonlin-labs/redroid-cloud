package config

import "testing"

func TestFromEnvRequiresEveryVariable(t *testing.T) {
	_, err := FromEnv(nil)
	if err == nil || !stringsContains(err.Error(), "STREAM_GATEWAY_LISTEN") {
		t.Fatalf("err = %v", err)
	}
}

func TestFromEnv(t *testing.T) {
	cfg, err := FromEnv([]string{
		"STREAM_GATEWAY_LISTEN=127.0.0.1:3200",
		"STREAM_GATEWAY_ICE_UDP_PORT=40000",
		"STREAM_GATEWAY_PUBLIC_IP=192.168.10.144",
		"STREAM_GATEWAY_BRIDGE_URL=http://127.0.0.1:3100",
		"STREAM_GATEWAY_BRIDGE_STREAM_KEY=0123456789abcdef0123456789abcdef",
		"STREAM_GATEWAY_MAX_SESSIONS=8",
	})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ICEUDPPort != 40000 || cfg.MaxSessions != 8 || cfg.PostTimeout.Seconds() != 10 {
		t.Fatalf("%#v", cfg)
	}
}

func TestFromEnvRejectsShortStreamKey(t *testing.T) {
	_, err := FromEnv([]string{
		"STREAM_GATEWAY_LISTEN=127.0.0.1:3200",
		"STREAM_GATEWAY_ICE_UDP_PORT=40000",
		"STREAM_GATEWAY_PUBLIC_IP=192.168.10.144",
		"STREAM_GATEWAY_BRIDGE_URL=http://127.0.0.1:3100",
		"STREAM_GATEWAY_BRIDGE_STREAM_KEY=short",
		"STREAM_GATEWAY_MAX_SESSIONS=8",
	})
	if err == nil {
		t.Fatal("expected short key to fail")
	}
}

func stringsContains(s, part string) bool {
	return len(s) >= len(part) && (s == part || len(part) == 0 || contains(s, part))
}

func contains(s, part string) bool {
	for i := 0; i+len(part) <= len(s); i++ {
		if s[i:i+len(part)] == part {
			return true
		}
	}
	return false
}
