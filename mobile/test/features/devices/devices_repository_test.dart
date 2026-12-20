import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/auth/renewal.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_repository.dart';

void main() {
  test(
    'parses the pool and marks a phone held by this user on another terminal',
    () async {
      final SessionCredentials credentials =
          SessionCredentials(baseUrl: defaultPlatformBaseUrl)
            ..apiToken = 'rdp_api_token_value_0123456789abcdef'
            ..sessionToken = 'session-token-value-0123456789abcdef'
            ..sessionExpiresAt = DateTime.utc(2026, 9, 23)
            ..userId = '33333333-3333-4333-8333-333333333333';
      final DevicesRepository repository = DevicesRepository(
        client: SessionClient(
          httpClient: MockClient((http.Request request) async {
            if (request.url.path == '/api/v1/pool/instances') {
              return _json(_poolBody());
            }
            expect(request.url.path, '/api/v1/control-sessions');
            return _json(_sessionsBody());
          }),
          store: _UnusedStore(),
          credentials: credentials,
          now: () => DateTime.utc(2026, 9, 22, 12),
          phase: () => RenewalPhase.idle,
        ),
      );

      final List<DeviceRow> rows = await repository.load();

      expect(rows, hasLength(1));
      expect(rows.single.displayName, '前台机');
      expect(rows.single.promptReleaseElsewhere, isTrue);
      expect(rows.single.androidRelease, '14');
    },
  );

  // An App restart exchanges a new web session; the session this phone
  // opened before must still read as "you are using it", not "another
  // terminal", and must be released without a prompt when resumed.
  test(
    'a session this phone opened before a restart is still its own',
    () async {
      const String sessionId = '22222222-2222-4222-8222-222222222222';
      final _MemoryStore store = _MemoryStore();
      SessionClient client({required List<String> held}) {
        final SessionCredentials credentials =
            SessionCredentials(baseUrl: defaultPlatformBaseUrl)
              ..apiToken = 'rdp_api_token_value_0123456789abcdef'
              ..profileId = 'profile-1';
        return SessionClient(
          httpClient: MockClient((http.Request request) async {
            switch (request.url.path) {
              case '/api/v1/auth/api-token-session':
                return _json(_exchangeBody());
              case '/api/v1/pool/instances':
                return _json(_poolBody());
              default:
                return _json(_sessionsBody(held: held));
            }
          }),
          store: store,
          credentials: credentials,
          now: () => DateTime.utc(2026, 9, 22, 12),
          phase: () => RenewalPhase.idle,
        );
      }

      // First run: this phone opens the session.
      final SessionClient first = client(held: <String>[sessionId]);
      await first.restore();
      await first.trackControlSession(sessionId);
      expect(first.credentials.trackedControlSessionIds, <String>[sessionId]);

      // Restart: a fresh client, a fresh web session.
      final SessionClient second = client(held: <String>[sessionId]);
      await second.restore();
      expect(second.credentials.trackedControlSessionIds, isEmpty);
      expect(second.credentials.inheritedControlSessionIds, {sessionId});
      final DeviceRow row = (await DevicesRepository(
        client: second,
      ).load()).single;
      expect(row.selfHere, isTrue);
      expect(row.promptReleaseElsewhere, isFalse);
      expect(row.elsewhereSessionId, sessionId);

      // Once the platform no longer lists it, it is forgotten for good.
      final SessionClient third = client(held: <String>[]);
      await third.restore();
      await DevicesRepository(client: third).load();
      expect(third.credentials.inheritedControlSessionIds, isEmpty);
      expect(jsonDecode(store.values.values.single), isEmpty);
    },
  );
}

String _exchangeBody() => jsonEncode(<String, Object?>{
  'data': <String, Object?>{
    'sessionToken': 'session-token-value-0123456789abcdef',
    'expiresAt': '2026-09-23T00:00:00.000Z',
    'profile': <String, Object?>{
      'id': '33333333-3333-4333-8333-333333333333',
      'username': 'admin',
      'displayName': 'admin',
    },
  },
});

class _MemoryStore implements SecureStore {
  final Map<String, String> values = <String, String>{};

  @override
  Future<void> delete(String key) async => values.remove(key);

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async => values[key] = value;
}

http.Response _json(String body) {
  return http.Response.bytes(
    utf8.encode(body),
    200,
    headers: <String, String>{
      'content-type': 'application/json; charset=utf-8',
    },
  );
}

String _poolBody() => jsonEncode(<String, Object?>{
  'data': <String, Object?>{
    'instances': <Object?>[
      <String, Object?>{
        'id': 'ins-1',
        'displayName': '前台机',
        'androidRelease': '14',
        'apiLevel': 34,
        'controller': <String, Object?>{
          'desired': 'running',
          'observed': 'available',
          'health': 'healthy',
          'publication': 'published',
          'observedAt': '2026-09-22T00:00:00.000Z',
        },
        'stf': <String, Object?>{
          'serial': '127.0.0.1:5555',
          'present': true,
          'ready': true,
          'using': true,
          'ownerLabel': 'alice',
          'observedAt': '2026-09-22T00:00:00.000Z',
          'freshness': 'fresh',
        },
        'access': <String, Object?>{
          'visible': true,
          'controllable': false,
          'reason': null,
        },
        'groups': <Object?>[],
        'bookings': <Object?>[],
        'activeControlSessionId': '22222222-2222-4222-8222-222222222222',
      },
    ],
  },
  'meta': <String, String>{'requestId': 'r', 'correlationId': 'c'},
});

String _sessionsBody({
  List<String> held = const <String>['22222222-2222-4222-8222-222222222222'],
}) => jsonEncode(<String, Object?>{
  'data': <String, Object?>{
    'sessions': <Object?>[
      for (final String id in held)
        <String, Object?>{
          'id': id,
          'userId': '33333333-3333-4333-8333-333333333333',
          'instanceId': 'ins-1',
          'status': 'active',
          'startedAt': '2026-09-22T00:00:00.000Z',
          'lastHeartbeatAt': null,
          'releasedAt': null,
          'reason': null,
          'capabilities': <String, String>{
            'control': 'supported',
            'dataPlane': 'redroid-control-v1',
          },
        },
    ],
  },
  'meta': <String, String>{'requestId': 'r', 'correlationId': 'c'},
});

class _UnusedStore implements SecureStore {
  @override
  Future<void> delete(String key) async {}

  @override
  Future<String?> read(String key) async => null;

  @override
  Future<void> write(String key, String value) async {}
}
