package store

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestRecordAuditEventPreservesAuthenticatedIdentity(t *testing.T) {
	database, err := Open(filepath.Join(t.TempDir(), "controller.db"))
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer database.Close()
	if err := Migrate(context.Background(), database); err != nil {
		t.Fatalf("Migrate() error = %v", err)
	}
	repository := NewRepository(database)
	ctx := domain.WithCorrelatedAuditIdentity(
		context.Background(),
		"platform-user",
		"platform",
		"correlation-phase2",
	)
	now := time.Date(2026, 8, 8, 3, 0, 0, 0, time.UTC)
	if err := repository.RecordAuditEvent(
		ctx,
		"catalog.image.pull.requested",
		"image",
		"redroid/redroid:16.0.0-latest",
		"accepted",
		map[string]any{"platform": "linux/amd64"},
		now,
	); err != nil {
		t.Fatalf("RecordAuditEvent() error = %v", err)
	}
	events, err := repository.ListAuditEvents(context.Background(), 10)
	if err != nil {
		t.Fatalf("ListAuditEvents() error = %v", err)
	}
	if len(events) != 1 {
		t.Fatalf("events=%#v", events)
	}
	var event map[string]any
	if err := json.Unmarshal(events[0].Event, &event); err != nil {
		t.Fatalf("decode stored event: %v", err)
	}
	if events[0].Actor != "platform-user" ||
		events[0].Source != "platform" ||
		events[0].Action != "catalog.image.pull.requested" ||
		events[0].TargetID != "redroid/redroid:16.0.0-latest" ||
		event["platform"] != "linux/amd64" ||
		event["correlationId"] != "correlation-phase2" {
		t.Fatalf("events=%#v", events)
	}
}
