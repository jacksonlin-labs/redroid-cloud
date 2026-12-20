package store

import (
	"context"
	"database/sql"
	"fmt"
	"io/fs"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

const publishRenameMigration = "025_publish_rename.sql"

// legacyPublishNames reads the column and request key 025 renames from out of
// the migration itself, so the fixture below always seeds exactly the shape
// the migration expects to find.
func legacyPublishNames(t *testing.T) (column, key string) {
	t.Helper()
	body, err := migrations.ReadFile("migrations/" + publishRenameMigration)
	if err != nil {
		t.Fatalf("read %s: %v", publishRenameMigration, err)
	}
	columnMatch := regexp.MustCompile(
		`RENAME COLUMN ([a-z_]+) TO publish;`,
	).FindSubmatch(body)
	keyMatch := regexp.MustCompile(
		`replace\(request_json, '"([A-Za-z]+)":', '"publish":'\)`,
	).FindSubmatch(body)
	if columnMatch == nil || keyMatch == nil {
		t.Fatalf("%s no longer names what it renames", publishRenameMigration)
	}
	return string(columnMatch[1]), string(keyMatch[1])
}

// databaseBefore applies every migration older than name, leaving the
// database exactly as an upgrade would find it.
func databaseBefore(t *testing.T, name string) *sql.DB {
	t.Helper()
	db := mustOpen(t, filepath.Join(t.TempDir(), "upgrade.db"))
	if _, err := db.Exec(`
		CREATE TABLE schema_migrations (
			version TEXT PRIMARY KEY,
			applied_at TEXT NOT NULL
		)
	`); err != nil {
		t.Fatalf("create schema migrations: %v", err)
	}
	entries, err := fs.ReadDir(migrations, "migrations")
	if err != nil {
		t.Fatalf("read migrations: %v", err)
	}
	sort.Slice(entries, func(i, j int) bool {
		return entries[i].Name() < entries[j].Name()
	})
	for _, entry := range entries {
		if entry.Name() >= name {
			break
		}
		body, err := migrations.ReadFile("migrations/" + entry.Name())
		if err != nil {
			t.Fatalf("read migration %s: %v", entry.Name(), err)
		}
		if err := applyMigration(
			context.Background(), db, entry.Name(), string(body),
		); err != nil {
			t.Fatalf("apply migration %s: %v", entry.Name(), err)
		}
	}
	return db
}

// Upgrading must not change whether an instance is published or should be,
// and an operation queued before the upgrade must keep its publish step.
func TestPublishRenameMigrationKeepsPublicationAndQueuedPlans(t *testing.T) {
	column, key := legacyPublishNames(t)
	db := databaseBefore(t, publishRenameMigration)
	now := time.Now().UTC().Format(timeLayout)
	for _, instance := range []struct {
		id          string
		publication string
		publish     int
	}{
		{"ins-published", "published", 1},
		{"ins-private", "unpublished", 0},
	} {
		if _, err := db.Exec(fmt.Sprintf(`
			INSERT INTO instances(
				id, logical_serial, desired_state, observed_state,
				health_state, publication_state, %s, created_at, updated_at
			) VALUES (?, ?, 'running', 'available', 'healthy', ?, ?, ?, ?)
		`, column),
			instance.id, "rd-"+instance.id, instance.publication,
			instance.publish, now, now,
		); err != nil {
			t.Fatalf("insert %s: %v", instance.id, err)
		}
	}
	queued := fmt.Sprintf(`{%q:true}`, key)
	finished := fmt.Sprintf(
		`{"resetData":false,%q:true,"previousDesired":"running",`+
			`"reconfigure":{"publish":true,"restart":true}}`,
		key,
	)
	for _, operation := range []struct {
		id, kind, status, request string
	}{
		{"op-queued", "start", "queued", queued},
		{"op-finished", "reconfigure", "succeeded", finished},
		{"op-other", "stop", "succeeded", `{"resetData":true}`},
	} {
		if _, err := db.Exec(`
			INSERT INTO operations(
				id, instance_id, operation_type, status, request_json,
				current_step, created_at, updated_at
			) VALUES (?, 'ins-published', ?, ?, ?, 'scheduled', ?, ?)
		`,
			operation.id, operation.kind, operation.status,
			operation.request, now, now,
		); err != nil {
			t.Fatalf("insert %s: %v", operation.id, err)
		}
	}

	if err := Migrate(context.Background(), db); err != nil {
		t.Fatalf("Migrate() error = %v", err)
	}

	for id, want := range map[string]struct {
		publication string
		publish     int
	}{
		"ins-published": {"published", 1},
		"ins-private":   {"unpublished", 0},
	} {
		var publication string
		var publish int
		if err := db.QueryRow(
			"SELECT publication_state, publish FROM instances WHERE id = ?", id,
		).Scan(&publication, &publish); err != nil {
			t.Fatalf("load %s: %v", id, err)
		}
		if publication != want.publication || publish != want.publish {
			t.Fatalf(
				"%s = %s/%d, want %s/%d",
				id, publication, publish, want.publication, want.publish,
			)
		}
	}
	var columns []string
	rows, err := db.Query("SELECT name FROM pragma_table_info('instances')")
	if err != nil {
		t.Fatalf("table info: %v", err)
	}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatalf("scan column: %v", err)
		}
		columns = append(columns, name)
	}
	if err := rows.Close(); err != nil {
		t.Fatalf("close table info: %v", err)
	}
	if slices.Contains(columns, column) || !slices.Contains(columns, "publish") {
		t.Fatalf("instances columns = %v", columns)
	}
	// The CHECK constraint 007 attached to the column moved with it.
	if _, err := db.Exec(
		"UPDATE instances SET publish = 2 WHERE id = 'ins-private'",
	); err == nil {
		t.Fatal("publish accepted a value other than 0 or 1")
	}

	for id, want := range map[string]string{
		"op-queued":   `{"publish":true}`,
		"op-finished": `{"resetData":false,"publish":true,"previousDesired":"running","reconfigure":{"publish":true,"restart":true}}`,
		"op-other":    `{"resetData":true}`,
	} {
		var request string
		if err := db.QueryRow(
			"SELECT request_json FROM operations WHERE id = ?", id,
		).Scan(&request); err != nil {
			t.Fatalf("load %s: %v", id, err)
		}
		if request != want {
			t.Fatalf("%s request = %s, want %s", id, request, want)
		}
	}
	plan, err := operationPlan(domain.OperationStart, `{"publish":true}`)
	if err != nil {
		t.Fatalf("operationPlan() error = %v", err)
	}
	if !slices.Contains(plan.Steps, domain.StepPublishDevice) {
		t.Fatalf("queued start lost its publish step: %v", plan.Steps)
	}
	claimed, err := NewRepository(db).ClaimNextOperation(
		context.Background(), "worker-upgrade", time.Now().UTC(), time.Minute,
	)
	if err != nil {
		t.Fatalf("ClaimNextOperation() error = %v", err)
	}
	if claimed.ID != "op-queued" {
		t.Fatalf("claimed %s, want op-queued", claimed.ID)
	}
}
