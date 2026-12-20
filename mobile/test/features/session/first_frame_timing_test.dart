import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/auth/renewal.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/session/debug_panel.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/features/stream/offer_session.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart';

void main() {
  test(
    'tapAt is earlier than answer and first frame is measured from tap',
    () async {
      final _Harness harness = _Harness();
      final Future<void> running = harness.coordinator.connect('inst-1');
      await harness.untilTicket();
      harness.offers.single.finishGathering('v=local-offer');
      await harness.untilStream();
      await harness.untilAnswered();

      final DateTime? tapped = harness.coordinator.tapAt;
      final DateTime? answered = harness.coordinator.answerAt;
      expect(tapped, isNotNull);
      expect(answered, isNotNull);
      expect(tapped!.isBefore(answered!), isTrue);
      expect(harness.coordinator.firstFrameFromTap, isNull);

      harness.offers.single.events?.onFirstFrame();
      await running;

      final Duration? fromTap = harness.coordinator.firstFrameFromTap;
      expect(fromTap, isNotNull);
      expect(fromTap!, harness.renderedAt.difference(tapped));
      expect(fromTap, greaterThan(harness.coordinator.firstFrameDelay!));
      expect(
        harness.coordinator.view().debug.firstFrameFromTapMs,
        fromTap.inMilliseconds,
      );
      expect(
        debugReadout(
          lookupAppLocalizations(const Locale('zh')),
          harness.coordinator.view().debug,
        ),
        contains('首帧(点击起) ${fromTap.inMilliseconds} ms'),
      );
    },
  );

  test('releasing before the first frame does not produce a value', () async {
    final _Harness harness = _Harness();
    final Future<void> running = harness.coordinator.connect('inst-1');
    await harness.untilTicket();
    harness.offers.single.finishGathering('v=local-offer');
    await harness.untilStream();
    await harness.untilAnswered();
    expect(harness.coordinator.tapAt, isNotNull);
    expect(
      harness.coordinator.answerAt!.isAfter(harness.coordinator.tapAt!),
      isTrue,
    );

    await harness.coordinator.release();
    await running;

    expect(harness.coordinator.snapshot.phase, SessionPhase.ended);
    expect(harness.coordinator.firstFrameFromTap, isNull);
    expect(harness.coordinator.view().debug.firstFrameFromTapMs, isNull);
    expect(
      debugReadout(
        lookupAppLocalizations(const Locale('zh')),
        harness.coordinator.view().debug,
      ),
      isNot(contains('首帧(点击起)')),
    );
  });
}

class _Harness {
  _Harness() {
    credentials.sessionToken = 'session-token';
    credentials.sessionExpiresAt = DateTime.utc(2026, 9, 23);
    coordinator = SessionCoordinator(
      client: SessionClient(
        httpClient: MockClient(_handle),
        store: _MemoryStore(),
        credentials: credentials,
        now: () => DateTime.utc(2026, 9, 22),
        phase: () => RenewalPhase.idle,
      ),
      mediaFactory: _FakeFactory(offers),
      wait: (Duration delay) async {},
      clock: (Duration delay, void Function() fire) => () {},
      onRenewal: (_) {},
      now: _now,
    );
  }

  final SessionCredentials credentials = SessionCredentials(
    baseUrl: 'https://192.168.10.144',
  );
  final List<_FakeOffer> offers = <_FakeOffer>[];
  final List<String> seen = <String>[];
  late final SessionCoordinator coordinator;
  DateTime _cursor = DateTime.utc(2026, 9, 26, 12);
  late DateTime renderedAt = _cursor;

  DateTime _now() {
    final DateTime value = _cursor;
    renderedAt = value;
    _cursor = _cursor.add(const Duration(milliseconds: 10));
    return value;
  }

  Future<http.Response> _handle(http.Request request) async {
    seen.add('${request.method} ${request.url.path}');
    if (request.method == 'POST' &&
        request.url.path == '/api/v1/control-sessions') {
      return _json(
        201,
        '{"data":{"id":"11111111-1111-4111-8111-111111111111"}}',
      );
    }
    if (request.url.path.endsWith('/ticket')) {
      return _json(
        201,
        '{"data":{"value":"0123456789abcdef0123456789abcdef"}}',
      );
    }
    if (request.method == 'POST' && request.url.path == '/stream/v1/sessions') {
      return _json(
        201,
        '{"data":{"streamId":"stream-1","answer":{"type":"answer","sdp":"v=answer"},"video":{"epoch":1,"width":1080,"height":2400},"audio":{"enabled":false}}}',
      );
    }
    if (request.method == 'DELETE' &&
        request.url.path.startsWith('/api/v1/control-sessions/')) {
      return _json(
        200,
        '{"data":{"released":true},"meta":{"requestId":"r","correlationId":"c"}}',
      );
    }
    if (request.method == 'DELETE') return http.Response('', 204);
    return http.Response('{}', 500);
  }

  Future<void> untilTicket() {
    return _until(() => seen.any((String line) => line.contains('/ticket')));
  }

  Future<void> untilStream() {
    return _until(
      () => seen.any((String line) => line == 'POST /stream/v1/sessions'),
    );
  }

  Future<void> untilAnswered() {
    return _until(() => coordinator.answerAt != null);
  }

  Future<void> _until(bool Function() ready) async {
    for (int i = 0; i < 50; i++) {
      if (ready()) return;
      await Future<void>.delayed(Duration.zero);
    }
    fail('timed out waiting for $seen');
  }
}

class _FakeFactory implements OfferSessionFactory {
  _FakeFactory(this.offers);

  final List<_FakeOffer> offers;

  @override
  Future<OfferSession> open() async {
    final _FakeOffer offer = _FakeOffer();
    offers.add(offer);
    return offer;
  }
}

class _FakeOffer implements OfferSession {
  final Completer<String> _gathered = Completer<String>();
  OfferEvents? events;

  void finishGathering(String sdp) {
    if (!_gathered.isCompleted) _gathered.complete(sdp);
  }

  @override
  Future<String> localOffer() => _gathered.future;

  @override
  Future<void> setAnswer(String sdp) async {}

  @override
  Future<Uint8List?> captureFrame() async => null;

  @override
  void bind(OfferEvents events) {
    this.events = events;
  }

  @override
  Widget? get videoView => const SizedBox.shrink();

  @override
  Future<void> send(RcMessage message) async {}

  @override
  Future<void> setAudioEnabled(bool enabled) async {}

  @override
  Future<InboundVideoSample?> videoStats() async => null;

  @override
  Future<void> close() async {
    if (!_gathered.isCompleted) {
      _gathered.completeError(StateError('closed'));
    }
  }
}

class _MemoryStore implements SecureStore {
  @override
  Future<void> delete(String key) async {}

  @override
  Future<String?> read(String key) async => null;

  @override
  Future<void> write(String key, String value) async {}
}

http.Response _json(int status, String body) {
  return http.Response.bytes(
    utf8.encode(body),
    status,
    headers: <String, String>{
      'content-type': 'application/json; charset=utf-8',
    },
  );
}
