enum RenewalPhase { idle, streaming, held, reconnecting }

/// 03 §1.3: renew only while idle, and only when less than 30 minutes remain.
bool shouldRenewSession({
  required RenewalPhase phase,
  required DateTime expiresAt,
  required DateTime now,
}) {
  if (phase != RenewalPhase.idle) return false;
  return expiresAt.difference(now) < const Duration(minutes: 30);
}
