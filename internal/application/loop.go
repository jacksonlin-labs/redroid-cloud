package application

import (
	"context"
	"log/slog"
	"time"
)

type RunOnceFunc func(context.Context) (bool, error)

func RunLoop(
	ctx context.Context,
	name string,
	interval time.Duration,
	runOnce RunOnceFunc,
	logger *slog.Logger,
) {
	if interval <= 0 || runOnce == nil || logger == nil {
		panic("invalid application loop configuration")
	}
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			worked, err := runOnce(ctx)
			if err != nil && ctx.Err() == nil {
				logger.Error("background loop iteration failed", "loop", name, "error", err)
			}
			delay := interval
			if worked {
				delay = 0
			}
			timer.Reset(delay)
		}
	}
}
