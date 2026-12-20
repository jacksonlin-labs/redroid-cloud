import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';

void main() {
  const SessionSnapshot idle = SessionSnapshot();

  test('each 03 §5 row moves to the specified phase', () {
    expect(
      reduceSession(idle, SessionSignal.tapDevice).phase,
      SessionPhase.acquiring,
    );
    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.acquiring),
        SessionSignal.acquired,
      ).phase,
      SessionPhase.negotiating,
    );

    final SessionSnapshot conflict = reduceSession(
      const SessionSnapshot(phase: SessionPhase.acquiring),
      SessionSignal.acquireConflict,
      occupant: 'alice',
    );
    expect(conflict.phase, SessionPhase.ended);
    expect(conflict.occupant, 'alice');

    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.negotiating),
        SessionSignal.answerReady,
      ).phase,
      SessionPhase.connecting,
    );
    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.negotiating),
        SessionSignal.signalFailed,
      ).phase,
      SessionPhase.ended,
    );
    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.connecting),
        SessionSignal.firstFrame,
      ).phase,
      SessionPhase.streaming,
    );

    final SessionSnapshot retry = reduceSession(
      const SessionSnapshot(phase: SessionPhase.connecting),
      SessionSignal.connectTimeout,
    );
    expect(retry.phase, SessionPhase.reconnecting);
    expect(retry.reconnectAttempt, 1);

    final SessionSnapshot grace = reduceSession(
      const SessionSnapshot(phase: SessionPhase.streaming),
      SessionSignal.iceDisconnected,
    );
    expect(grace.phase, SessionPhase.streaming);
    expect(grace.iceGrace, isTrue);
    expect(
      reduceSession(grace, SessionSignal.iceDisconnectExpired).phase,
      SessionPhase.reconnecting,
    );
    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.streaming),
        SessionSignal.iceFailed,
      ).phase,
      SessionPhase.reconnecting,
    );

    final SessionSnapshot revoked = reduceSession(
      const SessionSnapshot(phase: SessionPhase.streaming),
      SessionSignal.sessionEnded,
      endReason: 'CONTROL_SESSION_REVOKED',
    );
    expect(revoked.phase, SessionPhase.ended);
    expect(revoked.endReason, 'CONTROL_SESSION_REVOKED');

    expect(
      reduceSession(
        const SessionSnapshot(
          phase: SessionPhase.reconnecting,
          reconnectAttempt: 2,
        ),
        SessionSignal.firstFrame,
      ).phase,
      SessionPhase.streaming,
    );

    expect(
      reduceSession(
        const SessionSnapshot(
          phase: SessionPhase.reconnecting,
          reconnectAttempt: 3,
        ),
        SessionSignal.connectTimeout,
      ).phase,
      SessionPhase.ended,
    );

    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.streaming),
        SessionSignal.userDisconnect,
      ).phase,
      SessionPhase.held,
    );
    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.streaming),
        SessionSignal.appBackground,
      ).phase,
      SessionPhase.held,
    );
    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.held, hasControl: true),
        SessionSignal.userContinue,
      ).phase,
      SessionPhase.negotiating,
    );
    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.held, hasControl: true),
        SessionSignal.appForeground,
      ).phase,
      SessionPhase.negotiating,
    );
    final SessionSnapshot switched = reduceSession(
      const SessionSnapshot(phase: SessionPhase.streaming, hasControl: true),
      SessionSignal.profileSwitch,
    );
    expect(switched.phase, SessionPhase.negotiating);
    expect(switched.hasControl, isTrue);
    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.held, hasControl: true),
        SessionSignal.profileSwitch,
      ).phase,
      SessionPhase.held,
    );
    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.held),
        SessionSignal.holdExpired,
      ).phase,
      SessionPhase.ended,
    );

    for (final SessionPhase phase in SessionPhase.values) {
      if (phase == SessionPhase.ended || phase == SessionPhase.idle) continue;
      expect(
        reduceSession(
          SessionSnapshot(phase: phase),
          SessionSignal.userRelease,
        ).phase,
        SessionPhase.releasing,
        reason: phase.name,
      );
    }
    expect(
      reduceSession(
        const SessionSnapshot(phase: SessionPhase.releasing),
        SessionSignal.releaseFinished,
      ).phase,
      SessionPhase.ended,
    );
  });

  test('reconnect attempts wait 0.5s, 2s, then 5s', () {
    expect(reconnectDelay(1), const Duration(milliseconds: 500));
    expect(reconnectDelay(2), const Duration(seconds: 2));
    expect(reconnectDelay(3), const Duration(seconds: 5));
  });

  test('ice that recovers inside 3 seconds does not reconnect', () {
    final SessionSnapshot disconnected = reduceSession(
      const SessionSnapshot(phase: SessionPhase.streaming),
      SessionSignal.iceDisconnected,
    );
    final SessionSnapshot recovered = reduceSession(
      disconnected,
      SessionSignal.iceRecovered,
    );
    expect(recovered.phase, SessionPhase.streaming);
    expect(recovered.iceGrace, isFalse);
    expect(
      reduceSession(recovered, SessionSignal.iceDisconnectExpired).phase,
      SessionPhase.streaming,
    );
  });

  test('the third reconnect failure is terminal', () {
    SessionSnapshot state = const SessionSnapshot(
      phase: SessionPhase.connecting,
    );
    state = reduceSession(state, SessionSignal.connectTimeout);
    expect(state.reconnectAttempt, 1);
    state = reduceSession(state, SessionSignal.connectTimeout);
    expect(state.reconnectAttempt, 2);
    state = reduceSession(state, SessionSignal.signalFailed);
    expect(state.reconnectAttempt, 3);
    state = reduceSession(state, SessionSignal.iceFailed);
    expect(state.phase, SessionPhase.ended);
  });
}
