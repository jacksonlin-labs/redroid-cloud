package domain

import (
	"path/filepath"
	"testing"
	"time"
)

func TestQuarantineInputBuildsDeterministicSafePath(t *testing.T) {
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	input := QuarantineInput{
		ID:             "q-one",
		OperationID:    "op-one",
		InstanceID:     "ins-one",
		SourceDataPath: "/srv/redroid/instances/ins-one/data",
		QuarantineRoot: "/srv/redroid/quarantine",
		ProjectID:      20000,
		CreatedAt:      now,
		RetentionUntil: now.Add(4 * time.Hour),
	}
	if err := input.Validate(); err != nil {
		t.Fatalf("Validate() error = %v", err)
	}
	path, err := QuarantinePath(
		input.QuarantineRoot,
		input.InstanceID,
		input.OperationID,
	)
	if err != nil {
		t.Fatalf("QuarantinePath() error = %v", err)
	}
	expected := filepath.Join(
		"/srv/redroid/quarantine",
		"ins-one",
		"op-one",
	)
	if path != expected {
		t.Fatalf("path = %q, want %q", path, expected)
	}
}

func TestQuarantineInputRejectsUnsafeIdentityPathAndRetention(t *testing.T) {
	now := time.Now().UTC()
	valid := QuarantineInput{
		ID:             "q-one",
		OperationID:    "op-one",
		InstanceID:     "ins-one",
		SourceDataPath: "/srv/redroid/instances/ins-one/data",
		QuarantineRoot: "/srv/redroid/quarantine",
		ProjectID:      20000,
		CreatedAt:      now,
		RetentionUntil: now.Add(time.Hour),
	}
	tests := []func(*QuarantineInput){
		func(input *QuarantineInput) { input.OperationID = "../escape" },
		func(input *QuarantineInput) { input.SourceDataPath = "/etc/data" },
		func(input *QuarantineInput) { input.QuarantineRoot = "/" },
		func(input *QuarantineInput) { input.ProjectID = 0 },
		func(input *QuarantineInput) { input.RetentionUntil = now },
	}
	for _, mutate := range tests {
		input := valid
		mutate(&input)
		if err := input.Validate(); err == nil {
			t.Fatalf("Validate() accepted %#v", input)
		}
	}
}
