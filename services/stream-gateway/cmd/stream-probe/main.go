package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
)

func main() {
	opt, err := parseArgs(os.Args[1:], os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(2)
	}
	ctx, cancel := context.WithTimeout(context.Background(), probeTimeout(opt.Seconds))
	defer cancel()
	result, err := Run(ctx, opt)
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(result); err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
}

func parseArgs(args []string, getenv func(string) string) (Options, error) {
	fs := flag.NewFlagSet("stream-probe", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	platform := fs.String("platform", "", "platform origin")
	tokenEnv := fs.String("token-env", "", "env var holding the API token")
	instance := fs.String("instance", "", "instance id")
	seconds := fs.Int("seconds", 0, "seconds to sample after the first keyframe")
	if err := fs.Parse(args); err != nil {
		return Options{}, err
	}
	if *platform == "" || *tokenEnv == "" || *instance == "" || *seconds <= 0 {
		return Options{}, errors.New("usage: stream-probe --platform https://host --token-env REDROID_API_TOKEN --instance <id> --seconds 10")
	}
	token := getenv(*tokenEnv)
	if token == "" {
		return Options{}, fmt.Errorf("%s is empty", *tokenEnv)
	}
	return Options{
		Platform: *platform,
		Token:    token,
		Instance: *instance,
		Seconds:  *seconds,
	}, nil
}
