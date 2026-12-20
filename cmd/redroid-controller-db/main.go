package main

import (
	"context"
	"flag"
	"fmt"
	"os"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/store"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	ctx := context.Background()
	var err error
	switch os.Args[1] {
	case "backup":
		err = backup(ctx, os.Args[2:])
	case "verify":
		err = verify(ctx, os.Args[2:])
	case "restore":
		err = restore(ctx, os.Args[2:])
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func restore(ctx context.Context, arguments []string) error {
	flags := flag.NewFlagSet("restore", flag.ContinueOnError)
	backupPath := flags.String("backup", "", "verified backup file")
	destination := flags.String("destination", "", "new restored database file")
	if err := flags.Parse(arguments); err != nil {
		return err
	}
	if *backupPath == "" || *destination == "" {
		return fmt.Errorf("restore requires -backup and -destination")
	}
	if err := store.Restore(ctx, *backupPath, *destination); err != nil {
		return err
	}
	fmt.Printf("database restored and verified: %s\n", *destination)
	return nil
}

func backup(ctx context.Context, arguments []string) error {
	flags := flag.NewFlagSet("backup", flag.ContinueOnError)
	source := flags.String("source", "", "source controller database")
	destination := flags.String("destination", "", "new backup file")
	if err := flags.Parse(arguments); err != nil {
		return err
	}
	if *source == "" || *destination == "" {
		return fmt.Errorf("backup requires -source and -destination")
	}
	info, err := os.Stat(*source)
	if err != nil {
		return fmt.Errorf("stat source database: %w", err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("source database is not a regular file: %s", *source)
	}
	db, err := store.Open(*source)
	if err != nil {
		return err
	}
	defer db.Close()
	if err := store.Migrate(ctx, db); err != nil {
		return err
	}
	if err := store.Backup(ctx, db, *destination); err != nil {
		return err
	}
	fmt.Printf("backup verified: %s\n", *destination)
	return nil
}

func verify(ctx context.Context, arguments []string) error {
	flags := flag.NewFlagSet("verify", flag.ContinueOnError)
	path := flags.String("database", "", "database or backup file")
	if err := flags.Parse(arguments); err != nil {
		return err
	}
	if *path == "" {
		return fmt.Errorf("verify requires -database")
	}
	if err := store.Verify(ctx, *path); err != nil {
		return err
	}
	fmt.Printf("database verified: %s\n", *path)
	return nil
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: redroid-controller-db <backup|verify|restore> [flags]")
}
