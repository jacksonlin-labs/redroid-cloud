package rcinput

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

type fixture struct {
	Name      string          `json:"name"`
	Direction string          `json:"direction"`
	Hex       string          `json:"hex"`
	Decoded   json.RawMessage `json:"decoded"`
	Invalid   bool            `json:"invalid"`
}

func TestFixtures(t *testing.T) {
	dir := filepath.Join("..", "..", "..", "..", "protocol", "rc-input", "fixtures")
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, e := range entries {
		if e.IsDir() || filepath.Ext(e.Name()) != ".json" {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			t.Fatal(err)
		}
		var cases []fixture
		if err := json.Unmarshal(raw, &cases); err != nil {
			t.Fatalf("%s: %v", e.Name(), err)
		}
		for _, c := range cases {
			count++
			name := e.Name() + ":" + c.Name
			b, err := hex.DecodeString(c.Hex)
			if err != nil {
				t.Fatalf("%s hex: %v", name, err)
			}
			if c.Invalid {
				if _, err := Decode(b); err == nil {
					t.Fatalf("%s: expected decode error", name)
				}
				continue
			}
			m, err := Decode(b)
			if err != nil {
				t.Fatalf("%s decode: %v", name, err)
			}
			got := hex.EncodeToString(Encode(m))
			if got != c.Hex {
				t.Fatalf("%s encode got %s want %s", name, got, c.Hex)
			}
		}
	}
	t.Logf("rc-input fixture cases: %d", count)
	if count < 42 {
		t.Fatalf("case count %d < 42", count)
	}
}

func TestDecodeUnknownType(t *testing.T) {
	_, err := Decode([]byte{0x09})
	pe, ok := err.(*ProtocolError)
	if !ok || pe.Code != CodeUnsupported {
		t.Fatalf("err=%v", err)
	}
	if pe.Error() == "" {
		t.Fatal("empty error string")
	}
	_ = (&ProtocolError{Message: "x"}).Error()
}

func TestMessageTypeBytes(t *testing.T) {
	msgs := []Message{
		Touch{}, TouchMoveBatch{}, Key{}, TextInput{}, Scroll{}, ClipboardSet{},
		DeviceAction{}, Ping{}, VideoMeta{}, ClipboardUpdate{}, Ack{}, ErrorMsg{},
		SessionEnded{}, Pong{},
	}
	for _, m := range msgs {
		if m.Type() == 0 {
			t.Fatalf("zero type %T", m)
		}
	}
	if Encode(fakeMsg{}) != nil {
		t.Fatal("unknown encode")
	}
}

type fakeMsg struct{}

func (fakeMsg) Type() byte {
	return 0x99
}
