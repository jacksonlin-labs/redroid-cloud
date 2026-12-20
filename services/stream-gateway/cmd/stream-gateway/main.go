package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/bridge"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/config"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/peer"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/signaling"
)

func main() {
	cfg, err := config.FromEnv(os.Environ())
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	engine, err := peer.NewEngine("0.0.0.0", cfg.PublicIP, cfg.ICEUDPPort)
	if err != nil {
		log.Fatalf("ice: %v", err)
	}
	defer engine.Close()
	handler := signaling.New(signaling.Options{
		MaxSessions: cfg.MaxSessions,
		Bridge:      bridge.New(cfg.BridgeURL, cfg.BridgeStreamKey),
		Peer:        engine,
		PostTimeout: cfg.PostTimeout,
		ICETimeout:  cfg.ICETimeout,
		FailTimeout: cfg.DisconnectTimeout,
	})
	server := &http.Server{
		Addr:              cfg.Listen,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}
	ln, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		log.Fatalf("listen: %v", err)
	}
	go func() {
		if err := server.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("serve: %v", err)
		}
	}()
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		log.Printf("shutdown: %v", err)
	}
}
