package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestBackupRejectsMissingSourceWithoutCreatingIt(t *testing.T) {
	directory := t.TempDir()
	source := filepath.Join(directory, "missing.db")
	destination := filepath.Join(directory, "backup.db")

	err := backup(context.Background(), []string{
		"-source", source,
		"-destination", destination,
	})
	if err == nil {
		t.Fatal("backup accepted a missing source")
	}
	if _, statErr := os.Stat(source); !os.IsNotExist(statErr) {
		t.Fatalf("source was created, stat error = %v", statErr)
	}
	if _, statErr := os.Stat(destination); !os.IsNotExist(statErr) {
		t.Fatalf("destination was created, stat error = %v", statErr)
	}
}
