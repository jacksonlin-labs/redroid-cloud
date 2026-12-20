package store

import (
	"context"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestSetPublicationStateIsAuditedAndIdempotent(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("publication", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	initialAudits := countRows(t, db, "audit_events")
	now := time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	for _, state := range []domain.PublicationState{
		domain.PublicationPublishing,
		domain.PublicationPublished,
		domain.PublicationPublished,
		domain.PublicationUnpublished,
	} {
		if err := repository.SetPublicationState(
			context.Background(),
			reservation.InstanceID,
			state,
			now,
		); err != nil {
			t.Fatalf("SetPublicationState(%s) error = %v", state, err)
		}
	}
	var state string
	var version int
	if err := db.QueryRow(`
		SELECT publication_state, version
		FROM instances WHERE id = ?
	`, reservation.InstanceID).Scan(&state, &version); err != nil {
		t.Fatalf("load publication state: %v", err)
	}
	if state != string(domain.PublicationUnpublished) || version != 4 {
		t.Fatalf("state=%q version=%d", state, version)
	}
	if countRows(t, db, "audit_events") != initialAudits+3 {
		t.Fatal("idempotent publication transition wrote an extra audit")
	}
	var targetType string
	if err := db.QueryRow(`
		SELECT target_type FROM audit_events
		WHERE action = 'instance.publication.changed'
		ORDER BY id DESC LIMIT 1
	`).Scan(&targetType); err != nil {
		t.Fatalf("load publication audit: %v", err)
	}
	if targetType != "instance" {
		t.Fatalf("audit target_type = %q", targetType)
	}
}
