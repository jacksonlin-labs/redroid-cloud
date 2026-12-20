package store

import (
	"context"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func auditEvent(ctx context.Context, event map[string]any) map[string]any {
	identity, ok := domain.AuditIdentityFromContext(ctx)
	if !ok || identity.CorrelationID == "" {
		return event
	}
	copy := make(map[string]any, len(event)+1)
	for key, value := range event {
		copy[key] = value
	}
	copy["correlationId"] = identity.CorrelationID
	return copy
}

func auditIdentity(
	ctx context.Context,
	defaultActor string,
	defaultSource string,
) domain.AuditIdentity {
	if identity, ok := domain.AuditIdentityFromContext(ctx); ok {
		return identity
	}
	return domain.AuditIdentity{
		Actor:  defaultActor,
		Source: defaultSource,
	}
}
