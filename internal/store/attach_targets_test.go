package store

import (
	"context"
	"testing"
)

func TestListAttachTargetsOnlyReturnsPublishedAvailableInstances(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	published := leasedInstance(t, repository, "attach-published", true)
	notPublished := leasedInstance(t, repository, "attach-unpublished", false)
	pending := leasedInstance(t, repository, "attach-pending", true)
	stopped := leasedInstance(t, repository, "attach-stopped", true)
	for id, state := range map[string][2]string{
		published.InstanceID:    {"available", "published"},
		notPublished.InstanceID: {"available", "published"},
		pending.InstanceID:      {"available", "publishing"},
		stopped.InstanceID:      {"stopped", "published"},
	} {
		if _, err := db.Exec(`
			UPDATE instances SET observed_state = ?, publication_state = ?
			WHERE id = ?
		`, state[0], state[1], id); err != nil {
			t.Fatalf("seed instance %s: %v", id, err)
		}
	}
	targets, err := repository.ListAttachTargets(context.Background())
	if err != nil {
		t.Fatalf("ListAttachTargets() error = %v", err)
	}
	if len(targets) != 1 ||
		targets[0].InstanceID != published.InstanceID ||
		targets[0].ADBPort != published.ADBPort {
		t.Fatalf("targets = %#v, want only %s on %d", targets, published.InstanceID, published.ADBPort)
	}
}
