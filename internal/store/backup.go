package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
)

func Backup(ctx context.Context, db *sql.DB, destination string) error {
	if destination == "" {
		return errors.New("backup destination must not be empty")
	}
	absolute, err := filepath.Abs(destination)
	if err != nil {
		return fmt.Errorf("resolve backup destination: %w", err)
	}
	if _, err := os.Stat(absolute); err == nil {
		return fmt.Errorf("backup destination already exists: %s", absolute)
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("stat backup destination: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absolute), 0o750); err != nil {
		return fmt.Errorf("create backup directory: %w", err)
	}

	var quoted string
	if err := db.QueryRowContext(ctx, "SELECT quote(?)", absolute).Scan(&quoted); err != nil {
		return fmt.Errorf("quote backup destination: %w", err)
	}
	if _, err := db.ExecContext(ctx, "VACUUM INTO "+quoted); err != nil {
		return fmt.Errorf("SQLite online backup: %w", err)
	}
	if err := os.Chmod(absolute, 0o640); err != nil {
		return fmt.Errorf("set backup permissions: %w", err)
	}
	if err := Verify(ctx, absolute); err != nil {
		return fmt.Errorf("verify new backup: %w", err)
	}
	return nil
}

func Verify(ctx context.Context, path string) error {
	if path == "" {
		return errors.New("database path must not be empty")
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return fmt.Errorf("resolve database path: %w", err)
	}
	if _, err := os.Stat(absolute); err != nil {
		return fmt.Errorf("stat database: %w", err)
	}
	dsn := (&url.URL{Scheme: "file", Path: absolute}).String() + "?mode=ro"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return fmt.Errorf("open database read-only: %w", err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)

	var result string
	if err := db.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&result); err != nil {
		return fmt.Errorf("integrity check: %w", err)
	}
	if result != "ok" {
		return fmt.Errorf("integrity check failed: %s", result)
	}
	var migrations int
	if err := db.QueryRowContext(
		ctx,
		"SELECT COUNT(*) FROM schema_migrations",
	).Scan(&migrations); err != nil {
		return fmt.Errorf("verify schema migrations: %w", err)
	}
	if migrations == 0 {
		return errors.New("database has no applied schema migrations")
	}
	return nil
}

func Restore(ctx context.Context, backupPath, destination string) error {
	if err := Verify(ctx, backupPath); err != nil {
		return fmt.Errorf("verify backup before restore: %w", err)
	}
	if destination == "" {
		return errors.New("restore destination must not be empty")
	}
	absoluteDestination, err := filepath.Abs(destination)
	if err != nil {
		return fmt.Errorf("resolve restore destination: %w", err)
	}
	if _, err := os.Stat(absoluteDestination); err == nil {
		return fmt.Errorf("restore destination already exists: %s", absoluteDestination)
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("stat restore destination: %w", err)
	}
	absoluteBackup, err := filepath.Abs(backupPath)
	if err != nil {
		return fmt.Errorf("resolve backup path: %w", err)
	}
	source, err := os.Open(absoluteBackup)
	if err != nil {
		return fmt.Errorf("open backup: %w", err)
	}
	defer source.Close()
	if err := os.MkdirAll(filepath.Dir(absoluteDestination), 0o750); err != nil {
		return fmt.Errorf("create restore directory: %w", err)
	}
	target, err := os.OpenFile(
		absoluteDestination,
		os.O_CREATE|os.O_EXCL|os.O_WRONLY,
		0o640,
	)
	if err != nil {
		return fmt.Errorf("create restore destination: %w", err)
	}
	keep := false
	defer func() {
		_ = target.Close()
		if !keep {
			_ = os.Remove(absoluteDestination)
		}
	}()
	if _, err := io.Copy(target, source); err != nil {
		return fmt.Errorf("copy backup: %w", err)
	}
	if err := target.Sync(); err != nil {
		return fmt.Errorf("sync restored database: %w", err)
	}
	if err := target.Close(); err != nil {
		return fmt.Errorf("close restored database: %w", err)
	}
	if err := Verify(ctx, absoluteDestination); err != nil {
		return fmt.Errorf("verify restored database: %w", err)
	}
	keep = true
	return nil
}
