import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image/image.dart' as img;

import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/auth/renewal.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_store.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/features/stream/debug_stats.dart';
import 'package:redroid_mobile/features/stream/offer_session.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart';

void main() {
  test('posts the offer only after ICE gathering completes', () async {
    final _Harness harness = _Harness();
    final Future<void> running = harness.coordinator.connect('inst-1');
    await harness.untilTicket();

    expect(
      harness.seen.where((String line) => line.startsWith('POST /stream/')),
      isEmpty,
    );
    final http.Request acquire = harness.requests.first;
    expect(acquire.headers['idempotency-key'], isNotEmpty);
    expect(acquire.body, contains('"clipboard"'));

    harness.offers.single.finishGathering('v=local-offer');
    await harness.untilStream();

    final http.Request posted = harness.requests.last;
    expect(posted.url.path, '/stream/v1/sessions');
    expect(posted.body, contains('v=local-offer'));
    expect(posted.body, contains('"profile":"standard"'));
    final http.Request ticket = harness.requests[1];
    expect(jsonDecode(ticket.body), <String, Object?>{
      'capabilities': <String>['screen', 'input'],
    });

    harness.offers.single.events?.onFirstFrame();
    await running;

    expect(harness.coordinator.snapshot.phase, SessionPhase.streaming);
    expect(harness.coordinator.videoWidth, 1080);
    expect(harness.coordinator.videoHeight, 2400);
    expect(
      harness.credentials.trackedControlSessionIds,
      contains('11111111-1111-4111-8111-111111111111'),
    );
    expect(harness.renewals, contains(RenewalPhase.streaming));
  });

  test('a 409 shows the occupant and does not open a peer', () async {
    final _Harness harness = _Harness(conflict: true);
    await harness.coordinator.connect('inst-1');

    expect(harness.coordinator.snapshot.phase, SessionPhase.ended);
    expect(harness.coordinator.snapshot.occupant, 'alice');
    expect(harness.coordinator.failureMessage, '设备正被 alice 使用');
    expect(harness.offers, isEmpty);
    expect(
      harness.seen.where((String line) => line.contains('/ticket')),
      isEmpty,
    );
  });

  // The system file picker backgrounds the App for a second: foreground came
  // while the hold was still deleting the stream, was dropped, and 90 s later
  // the hold timer cleared the control session under a live stream, so every
  // tool silently did nothing.
  test(
    'a foreground during the hold resumes, and no timer drops the session',
    () async {
      final _Harness harness = _Harness();
      final Future<void> running = harness.coordinator.connect('inst-1');
      await harness.untilTicket();
      harness.offers.single.finishGathering('v=local-offer');
      await harness.untilStream();
      harness.offers.single.events?.onFirstFrame();
      await running;
      final String? sessionId = harness.coordinator.view().controlSessionId;
      expect(sessionId, isNotNull);

      final Future<void> held = harness.coordinator.background();
      final Future<void> resumed = harness.coordinator.foreground();
      await harness.untilOffers(2);
      harness.offers[1].finishGathering('v=second-offer');
      await harness.untilStream(count: 2);
      harness.offers[1].events?.onFirstFrame();
      await held;
      await resumed;

      expect(harness.coordinator.snapshot.phase, SessionPhase.streaming);
      harness.alarm?.call();
      expect(harness.coordinator.snapshot.phase, SessionPhase.streaming);
      expect(harness.coordinator.view().controlSessionId, sessionId);
    },
  );

  test(
    'background drops the stream and foreground signs a new ticket',
    () async {
      final _Harness harness = _Harness();
      final Future<void> running = harness.coordinator.connect('inst-1');
      await harness.untilTicket();
      harness.offers.single.finishGathering('v=local-offer');
      await harness.untilStream();
      harness.offers.single.events?.onFirstFrame();
      await running;

      await harness.coordinator.background();

      expect(harness.coordinator.snapshot.phase, SessionPhase.held);
      expect(harness.seen, contains('DELETE /stream/v1/sessions/stream-1'));
      expect(harness.pointers, 1);

      final Future<void> resumed = harness.coordinator.foreground();
      await harness.untilOffers(2);
      harness.offers[1].finishGathering('v=second-offer');
      await harness.untilStream(count: 2);
      harness.offers[1].events?.onFirstFrame();
      await resumed;

      expect(
        harness.seen.where(
          (String line) => line == 'POST /api/v1/control-sessions',
        ),
        hasLength(1),
      );
      expect(
        harness.seen.where((String line) => line.contains('/ticket')),
        hasLength(2),
      );
      expect(harness.coordinator.snapshot.phase, SessionPhase.streaming);
    },
  );

  test('the 2 s tick samples inbound video stats into the panel', () async {
    final _Harness harness = _Harness();
    final Future<void> running = harness.coordinator.connect('inst-1');
    await harness.untilTicket();
    harness.offers.single.finishGathering('v=local-offer');
    await harness.untilStream();
    harness.offers.single.events?.onFirstFrame();
    await running;

    harness.offers.single.stats = const InboundVideoSample(
      bytesReceived: 100000,
      framesDecoded: 10,
      packetsLost: 0,
      jitterSeconds: 0,
      decoder: 'VideoToolbox',
    );
    harness.alarm?.call();
    await Future<void>.delayed(const Duration(milliseconds: 20));
    harness.offers.single.stats = const InboundVideoSample(
      bytesReceived: 600000,
      framesDecoded: 70,
      packetsLost: 2,
      jitterSeconds: 0.008,
      decoder: 'VideoToolbox',
    );
    harness.alarm?.call();
    await Future<void>.delayed(Duration.zero);

    final DebugStats debug = harness.coordinator.view().debug;
    expect(debug.decoder, 'VideoToolbox');
    expect(debug.packetsLost, 2);
    expect(debug.jitterMs, 8);
    expect(debug.kbps, greaterThan(0));
    expect(debug.fps, greaterThan(0));
  });

  test('after the gateway ends a stream, connecting again works', () async {
    // LAN 2026-09-26: the stream ended, the App kept the released control
    // session (it read the platform's 200 as a failure), showed UNKNOWN,
    // and every retry DELETEd it again and gave up.
    final _Harness harness = _Harness();
    final Future<void> running = harness.coordinator.connect('inst-1');
    await harness.untilTicket();
    harness.offers.single.finishGathering('v=local-offer');
    await harness.untilStream();
    harness.offers.single.events?.onFirstFrame();
    await running;

    harness.offers.single.events?.onSessionEnded('SCRCPY_EXITED');
    await Future<void>.delayed(Duration.zero);
    expect(harness.coordinator.snapshot.phase, SessionPhase.ended);

    final Future<void> again = harness.coordinator.connect('inst-1');
    await harness.untilOffers(2);
    harness.offers[1].finishGathering('v=second-offer');
    await harness.untilStream(count: 2);
    harness.offers[1].events?.onFirstFrame();
    await again;

    expect(harness.coordinator.snapshot.phase, SessionPhase.streaming);
    expect(harness.coordinator.view().failureMessage, isNull);
    expect(
      harness.seen.where(
        (String line) => line.startsWith('DELETE /api/v1/control-sessions/'),
      ),
      hasLength(1),
    );
  });

  test('a failed start gives the device back instead of holding it', () async {
    // LAN 2026-09-26: a connect that never reached a picture left the control
    // session held; the device read "被 admin 使用中" until the 90 s timeout.
    final _Harness harness = _Harness(streamFails: true);
    final Future<void> running = harness.coordinator.connect('inst-1');
    await harness.untilTicket();
    harness.offers.single.finishGathering('v=local-offer');
    await running;
    await Future<void>.delayed(Duration.zero);

    expect(harness.coordinator.snapshot.phase, SessionPhase.ended);
    expect(
      harness.seen,
      contains(
        'DELETE /api/v1/control-sessions/11111111-1111-4111-8111-111111111111',
      ),
    );
    expect(harness.coordinator.instanceId, isNull);
  });

  test('a stream the gateway ends gives the device back', () async {
    final _Harness harness = _Harness();
    final Future<void> running = harness.coordinator.connect('inst-1');
    await harness.untilTicket();
    harness.offers.single.finishGathering('v=local-offer');
    await harness.untilStream();
    harness.offers.single.events?.onFirstFrame();
    await running;

    harness.offers.single.events?.onSessionEnded('SCRCPY_EXITED');
    await Future<void>.delayed(Duration.zero);
    await Future<void>.delayed(Duration.zero);

    expect(
      harness.seen,
      contains(
        'DELETE /api/v1/control-sessions/11111111-1111-4111-8111-111111111111',
      ),
    );
  });

  test('tapping the device this App holds resumes it', () async {
    final _Harness harness = _Harness();
    final Future<void> running = harness.coordinator.connect('inst-1');
    await harness.untilTicket();
    harness.offers.single.finishGathering('v=local-offer');
    await harness.untilStream();
    harness.offers.single.events?.onFirstFrame();
    await running;
    await harness.coordinator.disconnect();
    expect(harness.coordinator.snapshot.phase, SessionPhase.held);

    final Future<void> again = harness.coordinator.connect('inst-1');
    await harness.untilOffers(2);
    harness.offers[1].finishGathering('v=resume-offer');
    await harness.untilStream(count: 2);
    harness.offers[1].events?.onFirstFrame();
    await again;

    expect(harness.coordinator.snapshot.phase, SessionPhase.streaming);
    expect(
      harness.seen.where(
        (String line) => line == 'POST /api/v1/control-sessions',
      ),
      hasLength(1),
      reason: 'resume reuses the held control session',
    );
  });

  test('connecting to another device releases the one held first', () async {
    final _Harness harness = _Harness();
    final Future<void> running = harness.coordinator.connect('inst-1');
    await harness.untilTicket();
    harness.offers.single.finishGathering('v=local-offer');
    await harness.untilStream();
    harness.offers.single.events?.onFirstFrame();
    await running;

    final Future<void> other = harness.coordinator.connect('inst-2');
    await harness.untilOffers(2);
    harness.offers[1].finishGathering('v=other-offer');
    await harness.untilStream(count: 2);
    harness.offers[1].events?.onFirstFrame();
    await other;

    final int released = harness.seen.indexOf(
      'DELETE /api/v1/control-sessions/11111111-1111-4111-8111-111111111111',
    );
    final int acquiredAgain = harness.seen.lastIndexOf(
      'POST /api/v1/control-sessions',
    );
    expect(released, greaterThanOrEqualTo(0));
    expect(acquiredAgain, greaterThan(released));
    expect(harness.coordinator.instanceId, 'inst-2');
  });

  test(
    'switching releases the current session before creating the next',
    () async {
      final _Harness harness = _Harness();
      final Future<void> running = harness.coordinator.connect('inst-1');
      await harness.untilTicket();
      harness.offers.single.finishGathering('v=local-offer');
      await harness.untilStream();
      harness.offers.single.events?.onFirstFrame();
      await running;

      final Future<void> other = harness.coordinator.switchTo('inst-2');
      await harness.untilOffers(2);
      harness.offers[1].finishGathering('v=other-offer');
      await harness.untilStream(count: 2);
      harness.offers[1].events?.onFirstFrame();
      await other;

      final int released = harness.seen.indexOf(
        'DELETE /api/v1/control-sessions/11111111-1111-4111-8111-111111111111',
      );
      final int acquiredAgain = harness.seen.lastIndexOf(
        'POST /api/v1/control-sessions',
      );
      expect(released, greaterThanOrEqualTo(0));
      expect(acquiredAgain, greaterThan(released));
      expect(harness.coordinator.instanceId, 'inst-2');
    },
  );

  // C13: release and disconnect tear the peer down right after deciding to
  // keep a thumbnail. The grab has to finish first; a real peer returns
  // nothing once closed, and the old unawaited grab lost that race every time.
  for (final String exit in <String>['release', 'disconnect']) {
    test('$exit keeps a thumbnail grabbed before the peer closes', () async {
      final Directory root = await Directory.systemTemp.createTemp('thumbs');
      addTearDown(() => root.delete(recursive: true));
      final ThumbnailStore store = ThumbnailStore(root: root);
      final _Harness harness = _Harness(thumbnails: store);
      final Future<void> running = harness.coordinator.connect('inst-1');
      await harness.untilTicket();
      harness.offers.single.finishGathering('v=local-offer');
      await harness.untilStream();
      harness.offers.single.events?.onFirstFrame();
      await running;

      if (exit == 'release') {
        await harness.coordinator.release();
      } else {
        await harness.coordinator.disconnect();
      }

      expect(harness.offers.single.closed, isTrue);
      // The whole save, not just its .jpg: polling for the image let the
      // test finish while the .meta write was in flight, and the tearDown
      // then deleted the directory under it (about 1 run in 15).
      await harness.coordinator.thumbnailSaved;
      expect(store.pathsFor('local').keys, <String>['inst-1']);
      expect(
        File('${store.directoryFor('local').path}/inst-1.meta').existsSync(),
        isTrue,
      );
    });
  }

  test('release deletes the stream before the control session', () async {
    final _Harness harness = _Harness();
    final Future<void> running = harness.coordinator.connect('inst-1');
    await harness.untilTicket();
    harness.offers.single.finishGathering('v=local-offer');
    await harness.untilStream();
    harness.offers.single.events?.onFirstFrame();
    await running;

    await harness.coordinator.release();

    final int streamAt = harness.seen.indexOf(
      'DELETE /stream/v1/sessions/stream-1',
    );
    final int controlAt = harness.seen.indexOf(
      'DELETE /api/v1/control-sessions/11111111-1111-4111-8111-111111111111',
    );
    expect(streamAt, greaterThanOrEqualTo(0));
    expect(controlAt, greaterThan(streamAt));
    expect(harness.coordinator.snapshot.phase, SessionPhase.ended);
    expect(harness.credentials.trackedControlSessionIds, isEmpty);
  });

  test(
    'switching quality reopens the stream without a new control session',
    () async {
      final _Harness harness = _Harness();
      final Future<void> running = harness.coordinator.connect('inst-1');
      await harness.untilTicket();
      harness.offers.single.finishGathering('v=local-offer');
      await harness.untilStream();
      harness.offers.single.events?.onFirstFrame();
      await running;

      final Future<void> high = harness.coordinator.switchProfile(
        StreamProfile.high,
      );
      await harness.untilOffers(2);
      harness.offers[1].finishGathering('v=high-offer');
      await harness.untilStream(count: 2);
      harness.offers[1].events?.onFirstFrame();
      await high;

      final http.Request posted = harness.requests.last;
      expect(posted.body, contains('"profile":"high"'));
      expect(harness.coordinator.videoWidth, 1440);
      expect(harness.coordinator.videoHeight, 3120);
      expect(harness.coordinator.view().debug.targetKbps, 8000);
      expect(
        harness.seen.where(
          (String line) => line == 'POST /api/v1/control-sessions',
        ),
        hasLength(1),
      );
      expect(harness.seen, contains('DELETE /stream/v1/sessions/stream-1'));

      final Future<void> smooth = harness.coordinator.switchProfile(
        StreamProfile.smooth,
      );
      await harness.untilOffers(3);
      harness.offers[2].finishGathering('v=smooth-offer');
      await harness.untilStream(count: 3);
      harness.offers[2].events?.onFirstFrame();
      await smooth;

      expect(harness.requests.last.body, contains('"profile":"smooth"'));
      expect(harness.coordinator.videoWidth, 720);
      expect(harness.coordinator.videoHeight, 1560);
      expect(harness.coordinator.view().debug.targetKbps, 2000);
      expect(
        harness.seen.where(
          (String line) => line == 'POST /api/v1/control-sessions',
        ),
        hasLength(1),
      );
    },
  );
}

class _Harness {
  _Harness({
    this.conflict = false,
    this.streamFails = false,
    ThumbnailStore? thumbnails,
  }) {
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
      clock: (Duration delay, void Function() fire) {
        alarm = fire;
        return () {
          if (alarm == fire) alarm = null;
        };
      },
      onRenewal: renewals.add,
      cancelPointers: () async {
        pointers += 1;
      },
      thumbnails: thumbnails == null ? null : () async => thumbnails,
    );
  }

  final bool conflict;
  final bool streamFails;
  final SessionCredentials credentials = SessionCredentials(
    baseUrl: 'https://192.168.10.144',
  );
  final List<_FakeOffer> offers = <_FakeOffer>[];
  final List<String> seen = <String>[];
  final List<http.Request> requests = <http.Request>[];
  final List<RenewalPhase> renewals = <RenewalPhase>[];
  late final SessionCoordinator coordinator;
  void Function()? alarm;
  int pointers = 0;

  Future<http.Response> _handle(http.Request request) async {
    seen.add('${request.method} ${request.url.path}');
    requests.add(request);
    if (request.method == 'POST' &&
        request.url.path == '/api/v1/control-sessions') {
      if (conflict) {
        return _json(
          409,
          '{"error":{"code":"CONTROL_SESSION_ACTIVE","message":"busy","retryable":false,"details":{"user":"alice"}},"meta":{"requestId":"r","correlationId":"c"}}',
        );
      }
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
      if (streamFails) {
        return _json(
          503,
          '{"error":{"code":"STREAM_START_TIMEOUT","message":"timeout","retryable":true},"meta":{"requestId":"r","correlationId":"c"}}',
        );
      }
      final String body = request.body;
      final String streamId = body.contains('"high"')
          ? 'stream-high'
          : body.contains('"smooth"')
          ? 'stream-smooth'
          : 'stream-1';
      final String video = body.contains('"high"')
          ? '{"epoch":3,"width":1440,"height":3120}'
          : body.contains('"smooth"')
          ? '{"epoch":2,"width":720,"height":1560}'
          : '{"epoch":1,"width":1080,"height":2400}';
      return _json(
        201,
        '{"data":{"streamId":"$streamId","answer":{"type":"answer","sdp":"v=answer"},"video":$video,"audio":{"enabled":false}}}',
      );
    }
    // Match the real services: the platform releases a control session with
    // 200 and a body, the gateway deletes a stream with 204. A blanket 204
    // hid the App treating the platform's 200 as a failure.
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

  Future<void> untilStream({int count = 1}) {
    return _until(
      () =>
          seen
              .where((String line) => line == 'POST /stream/v1/sessions')
              .length >=
          count,
    );
  }

  Future<void> untilOffers(int count) {
    return _until(() => offers.length >= count);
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
  Future<String> localOffer() {
    return _gathered.future;
  }

  @override
  Future<void> setAnswer(String sdp) async {}

  bool closed = false;

  /// Like the plugin: the frame comes back over a platform channel, and a
  /// closed peer has no track to read.
  @override
  Future<Uint8List?> captureFrame() async {
    await Future<void>.delayed(Duration.zero);
    if (closed) throw StateError('peer closed');
    return img.encodePng(img.Image(width: 36, height: 78));
  }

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

  InboundVideoSample? stats;

  @override
  Future<InboundVideoSample?> videoStats() async => stats;

  @override
  Future<void> close() async {
    closed = true;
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
