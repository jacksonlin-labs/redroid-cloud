enum SessionPhase {
  idle,
  acquiring,
  negotiating,
  connecting,
  streaming,
  reconnecting,
  held,
  releasing,
  ended,
}

enum SessionSignal {
  tapDevice,
  acquired,
  acquireConflict,
  answerReady,
  signalFailed,
  firstFrame,
  connectTimeout,
  iceDisconnected,
  iceRecovered,
  iceDisconnectExpired,
  iceFailed,
  sessionEnded,
  userDisconnect,
  appBackground,
  userContinue,
  appForeground,
  holdExpired,
  userRelease,
  releaseFinished,
  profileSwitch,
}

class SessionSnapshot {
  const SessionSnapshot({
    this.phase = SessionPhase.idle,
    this.reconnectAttempt = 0,
    this.iceGrace = false,
    this.hasControl = false,
    this.occupant,
    this.endReason,
    this.failureStep,
  });

  final SessionPhase phase;
  final int reconnectAttempt;
  final bool iceGrace;
  final bool hasControl;
  final String? occupant;
  final String? endReason;
  final int? failureStep;

  bool get isTerminal => phase == SessionPhase.ended;

  SessionSnapshot copy({
    SessionPhase? phase,
    int? reconnectAttempt,
    bool? iceGrace,
    bool? hasControl,
    String? occupant,
    bool clearOccupant = false,
    String? endReason,
    bool clearEndReason = false,
    int? failureStep,
    bool clearFailureStep = false,
  }) {
    return SessionSnapshot(
      phase: phase ?? this.phase,
      reconnectAttempt: reconnectAttempt ?? this.reconnectAttempt,
      iceGrace: iceGrace ?? this.iceGrace,
      hasControl: hasControl ?? this.hasControl,
      occupant: clearOccupant ? null : occupant ?? this.occupant,
      endReason: clearEndReason ? null : endReason ?? this.endReason,
      failureStep: clearFailureStep ? null : failureStep ?? this.failureStep,
    );
  }
}

/// Backoff before reconnect attempt 1, 2, and 3.
Duration reconnectDelay(int attempt) {
  switch (attempt) {
    case 1:
      return const Duration(milliseconds: 500);
    case 2:
      return const Duration(seconds: 2);
    case 3:
      return const Duration(seconds: 5);
    default:
      throw ArgumentError.value(attempt, 'attempt', 'expected 1, 2, or 3');
  }
}

SessionSnapshot reduceSession(
  SessionSnapshot state,
  SessionSignal signal, {
  String? occupant,
  String? endReason,
}) {
  if (state.phase == SessionPhase.ended) return state;
  if (signal == SessionSignal.userRelease && state.phase != SessionPhase.idle) {
    return state.copy(
      phase: SessionPhase.releasing,
      reconnectAttempt: 0,
      iceGrace: false,
    );
  }
  if (state.phase == SessionPhase.releasing) {
    if (signal == SessionSignal.releaseFinished) {
      return _end(state, endReason: 'released', hasControl: false);
    }
    return state;
  }
  switch (signal) {
    case SessionSignal.tapDevice:
      if (state.phase != SessionPhase.idle) return state;
      return state.copy(phase: SessionPhase.acquiring, clearEndReason: true);
    case SessionSignal.acquired:
      if (state.phase != SessionPhase.acquiring) return state;
      return state.copy(phase: SessionPhase.negotiating, hasControl: true);
    case SessionSignal.acquireConflict:
      if (state.phase != SessionPhase.acquiring) return state;
      return _end(state, occupant: occupant);
    case SessionSignal.answerReady:
      if (state.phase != SessionPhase.negotiating) return state;
      return state.copy(phase: SessionPhase.connecting);
    case SessionSignal.signalFailed:
      if (state.phase == SessionPhase.acquiring ||
          state.phase == SessionPhase.negotiating) {
        return _end(state, endReason: endReason);
      }
      if (state.phase == SessionPhase.reconnecting) return _failAttempt(state);
      return state;
    case SessionSignal.firstFrame:
      if (state.phase != SessionPhase.connecting &&
          state.phase != SessionPhase.reconnecting) {
        return state;
      }
      return state.copy(
        phase: SessionPhase.streaming,
        reconnectAttempt: 0,
        iceGrace: false,
        clearEndReason: true,
      );
    case SessionSignal.connectTimeout:
      if (state.phase == SessionPhase.connecting) return _beginReconnect(state);
      if (state.phase == SessionPhase.reconnecting) return _failAttempt(state);
      return state;
    case SessionSignal.iceDisconnected:
      if (state.phase != SessionPhase.streaming) return state;
      return state.copy(iceGrace: true);
    case SessionSignal.iceRecovered:
      if (!state.iceGrace) return state;
      return state.copy(iceGrace: false);
    case SessionSignal.iceDisconnectExpired:
      if (state.phase == SessionPhase.streaming && state.iceGrace) {
        return _beginReconnect(state);
      }
      return state;
    case SessionSignal.iceFailed:
      if (state.phase == SessionPhase.streaming ||
          state.phase == SessionPhase.connecting) {
        return _beginReconnect(state);
      }
      if (state.phase == SessionPhase.reconnecting) return _failAttempt(state);
      return state;
    case SessionSignal.sessionEnded:
      if (state.phase == SessionPhase.idle) return state;
      return _end(state, endReason: endReason);
    case SessionSignal.userDisconnect:
    case SessionSignal.appBackground:
      if (!_canHold(state.phase)) return state;
      return state.copy(
        phase: SessionPhase.held,
        reconnectAttempt: 0,
        iceGrace: false,
      );
    case SessionSignal.userContinue:
    case SessionSignal.appForeground:
      if (state.phase != SessionPhase.held) return state;
      return state.copy(phase: SessionPhase.negotiating);
    case SessionSignal.holdExpired:
      if (state.phase != SessionPhase.held) return state;
      return _end(state, endReason: 'hold-expired', hasControl: false);
    case SessionSignal.profileSwitch:
      if (state.phase != SessionPhase.streaming) return state;
      return state.copy(
        phase: SessionPhase.negotiating,
        reconnectAttempt: 0,
        iceGrace: false,
      );
    case SessionSignal.userRelease:
    case SessionSignal.releaseFinished:
      return state;
  }
}

bool _canHold(SessionPhase phase) {
  return phase == SessionPhase.negotiating ||
      phase == SessionPhase.connecting ||
      phase == SessionPhase.streaming ||
      phase == SessionPhase.reconnecting;
}

SessionSnapshot _end(
  SessionSnapshot state, {
  String? endReason,
  String? occupant,
  bool? hasControl,
}) {
  final int step = switch (state.phase) {
    SessionPhase.acquiring => 1,
    SessionPhase.negotiating => 2,
    _ => 3,
  };
  return state.copy(
    phase: SessionPhase.ended,
    reconnectAttempt: 0,
    iceGrace: false,
    hasControl: hasControl ?? state.hasControl,
    occupant: occupant,
    endReason: endReason,
    failureStep: step,
  );
}

SessionSnapshot _beginReconnect(SessionSnapshot state) {
  return state.copy(
    phase: SessionPhase.reconnecting,
    reconnectAttempt: 1,
    iceGrace: false,
  );
}

SessionSnapshot _failAttempt(SessionSnapshot state) {
  if (state.reconnectAttempt >= 3) {
    return _end(state, endReason: 'reconnect-exhausted');
  }
  return state.copy(
    phase: SessionPhase.reconnecting,
    reconnectAttempt: state.reconnectAttempt + 1,
    iceGrace: false,
  );
}
