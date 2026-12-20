import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;

import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/auth/renewal.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_capture.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_store.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/features/stream/debug_stats.dart';
import 'package:redroid_mobile/features/stream/offer_session.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

typedef AlarmCancel = void Function();
typedef AlarmClock = AlarmCancel Function(Duration delay, void Function() fire);

const Duration connectAttemptLimit = Duration(seconds: 15);
const Duration iceDisconnectGrace = Duration(seconds: 3);
const Duration holdLimit = Duration(seconds: 90);

class SessionView {
  SessionView({
    required this.snapshot,
    this.failureMessage,
    this.videoWidth = 0,
    this.videoHeight = 0,
    this.epoch = 0,
    this.firstFrameDelay,
    this.firstFrameFromTap,
    this.video,
    this.profile = defaultStreamProfile,
    this.soundOn = true,
    this.delayMs,
    this.controlSessionId,
    DebugStats? debug,
  }) : debug = debug ?? DebugStats();

  final SessionSnapshot snapshot;
  final String? failureMessage;
  final int videoWidth;
  final int videoHeight;
  final int epoch;
  final Duration? firstFrameDelay;

  /// First picture minus the connect tap. Null until that picture arrives.
  final Duration? firstFrameFromTap;
  final Widget? video;
  final StreamProfile profile;
  final bool soundOn;
  final int? delayMs;
  final String? controlSessionId;
  final DebugStats debug;
}

class SessionCoordinator {
  SessionCoordinator({
    required this.client,
    required this.mediaFactory,
    required this.wait,
    required this.clock,
    required this.onRenewal,
    this.onChanged,
    this.cancelPointers = _noop,
    this.thumbnails,
    this.profileId = _localProfile,
    this.blockScreenCapture = _captureAllowed,
    DateTime Function()? now,
  }) : now = now ?? DateTime.now;

  final SessionClient client;
  final OfferSessionFactory mediaFactory;
  final Future<void> Function(Duration delay) wait;
  final AlarmClock clock;
  final void Function(RenewalPhase phase) onRenewal;
  final void Function()? onChanged;
  final Future<void> Function() cancelPointers;
  final Future<ThumbnailStore?> Function()? thumbnails;
  final String Function() profileId;
  final bool Function() blockScreenCapture;
  final DateTime Function() now;
  Future<void> Function() _pointerCancel = _noop;
  void Function(String text)? _deviceClipboard;

  SessionSnapshot snapshot = const SessionSnapshot();
  String? failureMessage;
  int videoWidth = 0;
  int videoHeight = 0;
  int epoch = 0;
  Duration? firstFrameDelay;
  Duration? firstFrameFromTap;
  Widget? video;
  StreamProfile profile = defaultStreamProfile;
  final DebugStats debug = DebugStats();
  bool soundOn = true;
  int? delayMs;
  final RttProbe _rtt = RttProbe();

  String? _controlSessionId;
  String? _instanceId;

  /// The device this session is for, while it holds or seeks control.
  String? get instanceId => _instanceId;
  String? _streamId;
  OfferSession? _media;
  int _generation = 0;
  bool _pumping = false;
  bool _disposed = false;

  /// The thumbnail write started by the last release or disconnect. It runs
  /// unawaited so leaving the page is not held up by disk I/O; tests await it
  /// instead of polling for a half-written file.
  Future<void> _thumbnailSave = Future<void>.value();

  @visibleForTesting
  Future<void> get thumbnailSaved => _thumbnailSave;
  DateTime? _tapAt;
  DateTime? _answerAt;

  /// When the user tapped connect for the attempt in progress.
  DateTime? get tapAt => _tapAt;

  /// When the signaling answer was applied for the attempt in progress.
  DateTime? get answerAt => _answerAt;
  AlarmCancel? _connectAlarm;
  AlarmCancel? _iceAlarm;
  AlarmCancel? _holdAlarm;

  /// True while [_hold] is between leaving the stream and settling on
  /// `held`: a foreground in that window (the system file picker returns
  /// within a second) is replayed once the hold settles instead of lost.
  bool _holding = false;
  SessionSignal? _pendingResume;
  AlarmCancel? _pingAlarm;
  Completer<void>? _attempt;

  SessionView view() {
    return SessionView(
      snapshot: snapshot,
      failureMessage: failureMessage,
      videoWidth: videoWidth,
      videoHeight: videoHeight,
      epoch: epoch,
      firstFrameDelay: firstFrameDelay,
      firstFrameFromTap: firstFrameFromTap,
      video: video,
      profile: profile,
      soundOn: soundOn,
      delayMs: delayMs,
      controlSessionId: _controlSessionId,
      debug: debug,
    );
  }

  Future<void> connect(String instanceId) async {
    if (_disposed) return;
    final SessionPhase current = snapshot.phase;
    // Tapping the device this App already holds resumes it instead of doing
    // nothing: tapDevice is ignored outside idle, which left the connect page
    // spinning and the device stuck until the 90 s heartbeat timeout (LAN).
    if (_instanceId == instanceId) {
      if (current == SessionPhase.held) {
        await continueSession();
        return;
      }
      if (_seekingOrStreaming(current)) return;
    }
    if (current != SessionPhase.idle && current != SessionPhase.ended) {
      await release();
    }
    if (snapshot.phase == SessionPhase.ended) {
      final bool gone = await _deleteControl();
      if (!gone) return;
      snapshot = const SessionSnapshot();
      failureMessage = null;
      _notify();
    }
    _markTap();
    _apply(SessionSignal.tapDevice);
    if (snapshot.phase != SessionPhase.acquiring) return;
    final _CallResult acquired = await _acquire(instanceId);
    if (snapshot.phase != SessionPhase.acquiring) return;
    if (!acquired.ok) {
      failureMessage = acquired.message;
      _apply(
        acquired.conflict
            ? SessionSignal.acquireConflict
            : SessionSignal.signalFailed,
        occupant: acquired.occupant,
      );
      return;
    }
    final String? sessionId = acquired.sessionId;
    if (sessionId == null) return;
    _controlSessionId = sessionId;
    _instanceId = instanceId;
    _track(sessionId);
    _apply(SessionSignal.acquired);
    await _openStream();
    await _pump();
  }

  Future<void> background() {
    return _hold(SessionSignal.appBackground);
  }

  Future<void> disconnect() {
    return _hold(SessionSignal.userDisconnect);
  }

  Future<void> foreground() {
    return _resume(SessionSignal.appForeground);
  }

  Future<void> continueSession() {
    return _resume(SessionSignal.userContinue);
  }

  Future<void> switchProfile(StreamProfile next) async {
    if (_disposed || snapshot.phase != SessionPhase.streaming) return;
    if (next == profile) return;
    profile = next;
    _generation += 1;
    _cancelAlarms();
    _finishAttempt();
    await cancelPointers();
    await _pointerCancel();
    await _deleteStream();
    if (snapshot.phase == SessionPhase.ended) return;
    _apply(SessionSignal.profileSwitch);
    await _openStream();
    await _pump();
  }

  Future<void> setSound(bool on) async {
    soundOn = on;
    final OfferSession? media = _media;
    if (media != null) await media.setAudioEnabled(on);
    _notify();
  }

  void bindPointerCancel(Future<void> Function()? cancel) {
    _pointerCancel = cancel ?? _noop;
  }

  void bindDeviceClipboard(void Function(String text)? handler) {
    _deviceClipboard = handler;
  }

  Future<Uint8List?> captureFrame() async {
    final OfferSession? media = _media;
    if (media == null) return null;
    return media.captureFrame();
  }

  Future<void> sendInput(RcMessage message) async {
    final OfferSession? media = _media;
    if (media == null) return;
    await media.send(message);
  }

  Future<void> switchTo(String instanceId) async {
    if (_disposed) return;
    if (_instanceId != instanceId &&
        snapshot.phase != SessionPhase.idle &&
        !snapshot.isTerminal) {
      await release();
    }
    await connect(instanceId);
  }

  Future<void> release() async {
    if (snapshot.phase == SessionPhase.idle || snapshot.isTerminal) return;
    await _rememberThumbnail();
    _generation += 1;
    _cancelAlarms();
    _finishAttempt();
    _apply(SessionSignal.userRelease);
    await _deleteStream();
    final bool gone = await _deleteControl();
    if (!gone) return;
    _instanceId = null;
    _apply(SessionSignal.releaseFinished);
  }

  Future<void> dispose() async {
    _disposed = true;
    _generation += 1;
    _cancelAlarms();
    _finishAttempt();
    await _closeMedia();
  }

  Future<void> _hold(SessionSignal signal) async {
    if (!_canLeaveStream(snapshot.phase)) return;
    _generation += 1;
    _cancelAlarms();
    _finishAttempt();
    _holding = true;
    _pendingResume = null;
    try {
      await cancelPointers();
      await _pointerCancel();
      // After the pointer CANCELs (a backgrounded App must not leave a finger
      // down), before the stream is closed.
      await _rememberThumbnail();
      await _deleteStream();
      if (snapshot.phase == SessionPhase.ended) return;
      _apply(signal);
      _holdAlarm = clock(holdLimit, () {
        // Only a hold that is still a hold expires; a timer that outlived a
        // resume must not drop the control session under a live stream.
        if (snapshot.phase != SessionPhase.held) return;
        _untrack(_controlSessionId);
        _controlSessionId = null;
        _apply(SessionSignal.holdExpired);
      });
    } finally {
      _holding = false;
    }
    final SessionSignal? pending = _pendingResume;
    _pendingResume = null;
    if (pending != null) await _resume(pending);
  }

  Future<void> _resume(SessionSignal signal) async {
    if (_holding) {
      _pendingResume = signal;
      return;
    }
    if (snapshot.phase != SessionPhase.held) return;
    _holdAlarm?.call();
    _holdAlarm = null;
    _apply(signal);
    await _openStream();
    await _pump();
  }

  Future<void> _pump() async {
    if (_pumping) return;
    _pumping = true;
    try {
      while (snapshot.phase == SessionPhase.reconnecting && !_disposed) {
        final int attempt = snapshot.reconnectAttempt;
        await wait(reconnectDelay(attempt));
        if (snapshot.phase != SessionPhase.reconnecting) return;
        if (snapshot.reconnectAttempt != attempt) return;
        await _openStream();
      }
    } finally {
      _pumping = false;
    }
  }

  Future<void> _openStream() async {
    final int generation = ++_generation;
    await _closeMedia();
    if (!_streamingPhase(generation)) return;
    final String? sessionId = _controlSessionId;
    if (sessionId == null) return;
    final _CallResult ticket = await _signTicket(sessionId);
    if (!_streamingPhase(generation)) return;
    if (!ticket.ok) {
      failureMessage = ticket.message;
      _apply(SessionSignal.signalFailed);
      return;
    }
    final String? ticketValue = ticket.ticket;
    if (ticketValue == null) return;
    final OfferSession media = await mediaFactory.open();
    if (!_streamingPhase(generation)) {
      await media.close();
      return;
    }
    _media = media;
    video = media.videoView;
    if (!soundOn) await media.setAudioEnabled(false);
    _notify();
    final Completer<void> attempt = Completer<void>();
    _attempt = attempt;
    media.bind(
      OfferEvents(
        onFirstFrame: () {
          if (!_streamingPhase(generation)) return;
          final DateTime rendered = now();
          final DateTime? started = _answerAt;
          if (started != null) firstFrameDelay = rendered.difference(started);
          final DateTime? tapped = _tapAt;
          if (tapped != null && firstFrameFromTap == null) {
            firstFrameFromTap = rendered.difference(tapped);
            debug.firstFrameFromTapMs = firstFrameFromTap!.inMilliseconds;
          }
          _apply(SessionSignal.firstFrame);
          _finishAttempt();
          _startPing();
        },
        onIceDisconnected: () {
          if (snapshot.phase != SessionPhase.streaming) return;
          _apply(SessionSignal.iceDisconnected);
          _iceAlarm?.call();
          _iceAlarm = clock(iceDisconnectGrace, () {
            _apply(SessionSignal.iceDisconnectExpired);
            if (snapshot.phase == SessionPhase.reconnecting) {
              unawaited(_pump());
            }
          });
        },
        onIceRecovered: () {
          _iceAlarm?.call();
          _iceAlarm = null;
          _apply(SessionSignal.iceRecovered);
        },
        onIceFailed: () {
          _iceAlarm?.call();
          _iceAlarm = null;
          _apply(SessionSignal.iceFailed);
          _finishAttempt();
          if (snapshot.phase == SessionPhase.reconnecting) {
            unawaited(_pump());
          }
        },
        onVideoMeta: (VideoMeta meta) {
          _noteVideo(meta.width, meta.height, meta.epoch);
          _notify();
        },
        onSessionEnded: (String reason) {
          failureMessage = messageForApiCode(L10n.active, reason);
          _apply(SessionSignal.sessionEnded, endReason: reason);
          _finishAttempt();
        },
        onClipboard: (String text) {
          _deviceClipboard?.call(text);
        },
        onPong: _onPong,
      ),
    );
    final String sdp;
    try {
      sdp = await media.localOffer();
    } on Object {
      if (!_streamingPhase(generation)) return;
      rethrow;
    }
    if (!_streamingPhase(generation)) return;
    final _CallResult posted = await _postOffer(
      sessionId: sessionId,
      ticket: ticketValue,
      sdp: sdp,
    );
    if (!_streamingPhase(generation)) return;
    final String? answer = posted.answerSdp;
    final String? streamId = posted.streamId;
    if (!posted.ok || answer == null || streamId == null) {
      failureMessage = posted.message;
      _apply(SessionSignal.signalFailed);
      _finishAttempt();
      return;
    }
    await media.setAnswer(answer);
    _streamId = streamId;
    _answerAt = now();
    final int? width = posted.videoWidth;
    final int? height = posted.videoHeight;
    final int? nextEpoch = posted.videoEpoch;
    if (width != null && height != null && nextEpoch != null) {
      _noteVideo(width, height, nextEpoch);
    }
    if (snapshot.phase == SessionPhase.negotiating) {
      _apply(SessionSignal.answerReady);
    } else {
      _notify();
    }
    _connectAlarm?.call();
    _connectAlarm = clock(connectAttemptLimit, () {
      if (!_streamingPhase(generation)) return;
      _apply(SessionSignal.connectTimeout);
      _finishAttempt();
    });
    await attempt.future;
    _connectAlarm?.call();
    _connectAlarm = null;
  }

  bool _streamingPhase(int generation) {
    if (generation != _generation || _disposed) return false;
    final SessionPhase phase = snapshot.phase;
    return phase == SessionPhase.negotiating ||
        phase == SessionPhase.connecting ||
        phase == SessionPhase.reconnecting;
  }

  Future<_CallResult> _acquire(String instanceId) async {
    final http.Response response = await client.send(
      method: 'POST',
      path: '/api/v1/control-sessions',
      headers: <String, String>{'Idempotency-Key': newRequestId()},
      jsonBody: <String, Object?>{
        'instanceId': instanceId,
        'mode': 'control',
        'requestedCapabilities': <String>['screen', 'input', 'clipboard'],
      },
    );
    if (response.statusCode == 201) {
      final Map<String, Object?> data = _data(response);
      return _CallResult.ok(sessionId: requiredString(data, 'id'));
    }
    return _failed(response, conflict: response.statusCode == 409);
  }

  Future<_CallResult> _signTicket(String sessionId) async {
    final http.Response response = await client.send(
      method: 'POST',
      path: '/api/v1/control-sessions/$sessionId/ticket',
      jsonBody: <String, Object?>{
        'capabilities': <String>['screen', 'input'],
      },
    );
    if (response.statusCode == 201) {
      final Map<String, Object?> data = _data(response);
      return _CallResult.ok(ticket: requiredString(data, 'value'));
    }
    return _failed(response, conflict: false);
  }

  Future<_CallResult> _postOffer({
    required String sessionId,
    required String ticket,
    required String sdp,
  }) async {
    final http.Response response = await client.send(
      method: 'POST',
      path: '/stream/v1/sessions',
      jsonBody: <String, Object?>{
        'controlSessionId': sessionId,
        'ticket': ticket,
        'profile': profile.wire,
        'offer': <String, String>{'type': 'offer', 'sdp': sdp},
      },
    );
    if (response.statusCode == 201) {
      final Map<String, Object?> data = _data(response);
      final Map<String, Object?> answer = jsonMap(data['answer']);
      final Map<String, Object?> videoMeta = jsonMap(data['video']);
      return _CallResult.ok(
        streamId: requiredString(data, 'streamId'),
        answerSdp: requiredString(answer, 'sdp'),
        videoWidth: _int(videoMeta, 'width'),
        videoHeight: _int(videoMeta, 'height'),
        videoEpoch: _int(videoMeta, 'epoch'),
      );
    }
    return _failed(response, conflict: false);
  }

  Future<void> _deleteStream() async {
    final String? streamId = _streamId;
    _streamId = null;
    await _closeMedia();
    video = null;
    if (streamId == null) return;
    final http.Response response = await client.send(
      method: 'DELETE',
      path: '/stream/v1/sessions/$streamId',
    );
    if (response.statusCode != 204 && response.statusCode != 404) {
      failureMessage = exceptionForResponse(L10n.active, response).message;
    }
  }

  Future<bool> _deleteControl() async {
    final String? sessionId = _controlSessionId;
    if (sessionId == null) return true;
    final http.Response response = await client.send(
      method: 'DELETE',
      path: '/api/v1/control-sessions/$sessionId',
    );
    // The platform answers 200 with a body; 204 and 404 also mean gone.
    if (response.statusCode == 200 ||
        response.statusCode == 204 ||
        response.statusCode == 404) {
      _untrack(sessionId);
      _controlSessionId = null;
      return true;
    }
    failureMessage = exceptionForResponse(L10n.active, response).message;
    _notify();
    return false;
  }

  void _markTap() {
    _tapAt = now();
    _answerAt = null;
    firstFrameFromTap = null;
    debug.firstFrameFromTapMs = null;
  }

  void _apply(SessionSignal signal, {String? occupant, String? endReason}) {
    final SessionPhase before = snapshot.phase;
    final SessionSnapshot next = reduceSession(
      snapshot,
      signal,
      occupant: occupant,
      endReason: endReason,
    );
    if (shouldCaptureThumbnail(before, next.phase) &&
        next.phase == SessionPhase.ended) {
      unawaited(_rememberThumbnail());
    }
    snapshot = next;
    _notify();
    if (before != SessionPhase.ended &&
        snapshot.phase == SessionPhase.ended &&
        snapshot.endReason != 'released') {
      unawaited(_abandonControl());
    }
  }

  /// A session that ended on its own (timeouts, failed connect, gateway end,
  /// hold expiry) gives the device back at once instead of leaving it held
  /// until the platform's 90 s heartbeat timeout. 404 counts as released.
  Future<void> _abandonControl() async {
    if (_controlSessionId == null) {
      _instanceId = null;
      return;
    }
    final String? shown = failureMessage;
    await _deleteStream();
    final bool gone = await _deleteControl();
    failureMessage = shown;
    if (gone) _instanceId = null;
    _notify();
  }

  /// Grabs the frame now, while the peer is still open (bounded by
  /// thumbnailCaptureLimit), then encodes and saves in the background.
  Future<void> _rememberThumbnail() async {
    if (snapshot.phase != SessionPhase.streaming) return;
    final OfferSession? media = _media;
    final String? instanceId = _instanceId;
    final Future<ThumbnailStore?> Function()? open = thumbnails;
    if (media == null || instanceId == null || open == null) return;
    final String profile = profileId();
    final bool blocked = blockScreenCapture();
    final DateTime capturedAt = now();
    final Uint8List? frame = blocked
        ? null
        : await captureThumbnailFrame(media.captureFrame);
    unawaited(
      _thumbnailSave = () async {
        final ThumbnailStore? store = await open();
        if (store == null) return;
        await saveThumbnail(
          capture: () async => frame,
          store: store,
          profileId: profile,
          instanceId: instanceId,
          blockScreenCapture: blocked,
          capturedAt: capturedAt,
        );
      }(),
    );
  }

  void _notify() {
    onRenewal(_renewalFor(snapshot.phase));
    onChanged?.call();
  }

  void _track(String id) {
    unawaited(client.trackControlSession(id));
  }

  void _untrack(String? id) {
    if (id == null) return;
    unawaited(client.untrackControlSession(id));
  }

  void _finishAttempt() {
    final Completer<void>? attempt = _attempt;
    if (attempt != null && !attempt.isCompleted) attempt.complete();
  }

  Future<void> _closeMedia() async {
    final OfferSession? media = _media;
    _media = null;
    if (media != null) await media.close();
  }

  void _cancelAlarms() {
    _connectAlarm?.call();
    _connectAlarm = null;
    _iceAlarm?.call();
    _iceAlarm = null;
    _holdAlarm?.call();
    _holdAlarm = null;
    _stopPing();
  }

  void _noteVideo(int width, int height, int nextEpoch) {
    videoWidth = width;
    videoHeight = height;
    epoch = nextEpoch;
    debug.applyFrame(
      profile: profile,
      width: width,
      height: height,
      epoch: nextEpoch,
      streamId: _streamId ?? '',
    );
  }

  void _startPing() {
    _stopPing();
    if (snapshot.phase != SessionPhase.streaming) return;
    _pingAlarm = clock(const Duration(seconds: 2), () {
      unawaited(_sendPing());
      unawaited(_sampleStats());
      _startPing();
    });
  }

  void _stopPing() {
    _pingAlarm?.call();
    _pingAlarm = null;
  }

  Future<void> _sendPing() async {
    final Ping ping = _rtt.ping(clientTs: now().millisecondsSinceEpoch);
    await sendInput(ping);
  }

  Future<void> _sampleStats() async {
    final OfferSession? media = _media;
    if (media == null) return;
    final InboundVideoSample? sample = await media.videoStats();
    if (sample == null || !identical(media, _media)) return;
    debug.applyInbound(sample, atMs: now().millisecondsSinceEpoch);
    _notify();
  }

  void _onPong(Pong pong) {
    final int nowMs = now().millisecondsSinceEpoch;
    final int? elapsed = _rtt.rtt(pong, nowMs: nowMs);
    if (elapsed == null) return;
    debug.addRtt(elapsed, atMs: nowMs);
    delayMs = elapsed;
    _notify();
  }
}

bool _canLeaveStream(SessionPhase phase) {
  return phase == SessionPhase.negotiating ||
      phase == SessionPhase.connecting ||
      phase == SessionPhase.streaming ||
      phase == SessionPhase.reconnecting;
}

RenewalPhase _renewalFor(SessionPhase phase) {
  switch (phase) {
    case SessionPhase.held:
      return RenewalPhase.held;
    case SessionPhase.reconnecting:
      return RenewalPhase.reconnecting;
    case SessionPhase.idle:
    case SessionPhase.ended:
      return RenewalPhase.idle;
    case SessionPhase.acquiring:
    case SessionPhase.negotiating:
    case SessionPhase.connecting:
    case SessionPhase.streaming:
    case SessionPhase.releasing:
      return RenewalPhase.streaming;
  }
}

Map<String, Object?> _data(http.Response response) {
  return jsonMap(jsonMap(decodeJson(response.body))['data']);
}

int? _int(Map<String, Object?> json, String key) {
  final Object? value = json[key];
  if (value is int) return value;
  throw FormatException('missing $key');
}

_CallResult _failed(http.Response response, {required bool conflict}) {
  final ApiCallException error = exceptionForResponse(L10n.active, response);
  String? occupant;
  try {
    final Map<String, Object?> root = jsonMap(decodeJson(response.body));
    final Map<String, Object?> body = jsonMap(root['error']);
    final Object? details = body['details'];
    if (details != null) {
      final Map<String, Object?> map = jsonMap(details);
      final Object? user = map['user'] ?? map['owner'] ?? map['ownerLabel'];
      if (user is String && user.isNotEmpty) occupant = user;
    }
  } on FormatException {
    occupant = null;
  }
  return _CallResult.fail(
    message: error.message,
    conflict: conflict,
    occupant: occupant,
  );
}

class _CallResult {
  const _CallResult._({
    required this.ok,
    required this.conflict,
    this.message,
    this.occupant,
    this.sessionId,
    this.ticket,
    this.streamId,
    this.answerSdp,
    this.videoWidth,
    this.videoHeight,
    this.videoEpoch,
  });

  const _CallResult.ok({
    String? sessionId,
    String? ticket,
    String? streamId,
    String? answerSdp,
    int? videoWidth,
    int? videoHeight,
    int? videoEpoch,
  }) : this._(
         ok: true,
         conflict: false,
         sessionId: sessionId,
         ticket: ticket,
         streamId: streamId,
         answerSdp: answerSdp,
         videoWidth: videoWidth,
         videoHeight: videoHeight,
         videoEpoch: videoEpoch,
       );

  const _CallResult.fail({
    required String message,
    required bool conflict,
    String? occupant,
  }) : this._(
         ok: false,
         conflict: conflict,
         message: message,
         occupant: occupant,
       );

  final bool ok;
  final bool conflict;
  final String? message;
  final String? occupant;
  final String? sessionId;
  final String? ticket;
  final String? streamId;
  final String? answerSdp;
  final int? videoWidth;
  final int? videoHeight;
  final int? videoEpoch;
}

Future<void> _noop() async {}

String _localProfile() => 'local';

bool _captureAllowed() => false;

bool _seekingOrStreaming(SessionPhase phase) {
  return phase == SessionPhase.acquiring ||
      phase == SessionPhase.negotiating ||
      phase == SessionPhase.connecting ||
      phase == SessionPhase.streaming ||
      phase == SessionPhase.reconnecting;
}
