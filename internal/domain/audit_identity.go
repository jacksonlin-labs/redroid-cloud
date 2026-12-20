package domain

import "context"

type auditIdentityKey struct{}

type AuditIdentity struct {
	Actor         string
	Source        string
	CorrelationID string
}

func WithAuditIdentity(
	ctx context.Context,
	actor string,
	source string,
) context.Context {
	return WithCorrelatedAuditIdentity(ctx, actor, source, "")
}

func WithCorrelatedAuditIdentity(
	ctx context.Context,
	actor string,
	source string,
	correlationID string,
) context.Context {
	return context.WithValue(ctx, auditIdentityKey{}, AuditIdentity{
		Actor:         actor,
		Source:        source,
		CorrelationID: correlationID,
	})
}

func AuditIdentityFromContext(ctx context.Context) (AuditIdentity, bool) {
	identity, ok := ctx.Value(auditIdentityKey{}).(AuditIdentity)
	return identity, ok && identity.Actor != "" && identity.Source != ""
}
