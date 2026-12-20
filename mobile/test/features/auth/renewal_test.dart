import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/features/auth/renewal.dart';

void main() {
  final DateTime now = DateTime.utc(2026, 9, 22, 12);

  test('renews only while idle and under 30 minutes remaining', () {
    expect(
      shouldRenewSession(
        phase: RenewalPhase.idle,
        expiresAt: now.add(const Duration(minutes: 30)),
        now: now,
      ),
      isFalse,
    );
    expect(
      shouldRenewSession(
        phase: RenewalPhase.idle,
        expiresAt: now.add(
          const Duration(minutes: 30) - const Duration(milliseconds: 1),
        ),
        now: now,
      ),
      isTrue,
    );
    expect(
      shouldRenewSession(
        phase: RenewalPhase.idle,
        expiresAt: now.subtract(const Duration(seconds: 1)),
        now: now,
      ),
      isTrue,
    );
  });

  test('does not renew while streaming, held, or reconnecting', () {
    final DateTime soon = now.add(const Duration(minutes: 1));
    expect(
      shouldRenewSession(
        phase: RenewalPhase.streaming,
        expiresAt: soon,
        now: now,
      ),
      isFalse,
    );
    expect(
      shouldRenewSession(phase: RenewalPhase.held, expiresAt: soon, now: now),
      isFalse,
    );
    expect(
      shouldRenewSession(
        phase: RenewalPhase.reconnecting,
        expiresAt: soon,
        now: now,
      ),
      isFalse,
    );
  });
}
