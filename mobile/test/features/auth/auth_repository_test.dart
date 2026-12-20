import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/features/auth/auth_repository.dart';
import 'package:redroid_mobile/features/auth/renewal.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';

const String _apiToken = 'rdp_api_token_value_0123456789abcdef';
const String _sessionToken = 'session-token-value-0123456789abcdef';
const String _newSessionToken = 'renewed-session-token-0123456789abcd';

void main() {
  test(
    'login success stores the api token and keeps the session in memory',
    () async {
      final _MemoryStore store = _MemoryStore();
      await _seedProfile(store);
      final List<http.Request> seen = <http.Request>[];
      final SessionCredentials credentials = SessionCredentials(
        baseUrl: defaultPlatformBaseUrl,
      );
      final AuthRepository repository = _repository(
        store: store,
        credentials: credentials,
        handler: (http.Request request) async {
          seen.add(request);
          expect(request.method, 'POST');
          expect(request.url.path, '/api/v1/auth/mobile/login');
          expect(request.headers['authorization'], isNull);
          expect(request.headers['accept-language'], 'zh-CN');
          expect(
            request.headers['x-request-id'],
            matches(
              RegExp(
                r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
              ),
            ),
          );
          expect(request.body, contains('"username":"alice"'));
          expect(request.body, contains('"password":"secret"'));
          expect(request.body, contains('"platform":"android"'));
          expect(request.body, contains('"deviceName":"${'n' * 64}"'));
          return http.Response(jsonEncode(_loginBody()), 200);
        },
      );

      await repository.login(
        baseUrl: '$defaultPlatformBaseUrl/',
        username: 'alice',
        password: 'secret',
        deviceName: 'n' * 70,
        platform: 'android',
      );

      expect(seen, hasLength(1));
      expect(store.values[profileTokenKey('lab')], _apiToken);
      expect(store.values.containsKey(apiTokenStorageKey), isFalse);
      expect(store.values.containsKey(platformBaseUrlKey), isFalse);
      expect(store.values.containsKey('mobile.sessionToken'), isFalse);
      expect(credentials.sessionToken, _sessionToken);
      expect(credentials.apiToken, _apiToken);
      expect(credentials.username, 'alice');
      expect(credentials.displayName, 'Alice');
      expect(credentials.profileId, 'lab');
    },
  );

  test('login maps credential, password, and permission errors', () async {
    const Map<String, String> cases = <String, String>{
      'INVALID_CREDENTIALS': '账号或密码错误',
      'AUTH_INVALID_CREDENTIALS': '账号或密码错误',
      'AUTH_PASSWORD_CHANGE_REQUIRED': '需要先在网页控制台修改密码',
      'MOBILE_NOT_PERMITTED': '你的账号没有远程控制权限',
    };
    for (final MapEntry<String, String> entry in cases.entries) {
      final AuthRepository repository = _repository(
        store: _MemoryStore(),
        credentials: SessionCredentials(baseUrl: defaultPlatformBaseUrl),
        handler: (http.Request request) async {
          return http.Response(_errorBody(entry.key), 401);
        },
      );
      await expectLater(
        repository.login(
          baseUrl: defaultPlatformBaseUrl,
          username: 'alice',
          password: 'nope',
          deviceName: 'Pixel',
          platform: 'android',
        ),
        throwsA(
          isA<ApiCallException>().having(
            (ApiCallException error) => error.message,
            'message',
            entry.value,
          ),
        ),
      );
    }
  });

  test('login maps an unreachable platform and a TLS failure', () async {
    final AuthRepository offline = _repository(
      store: _MemoryStore(),
      credentials: SessionCredentials(baseUrl: defaultPlatformBaseUrl),
      handler: (http.Request request) async {
        throw const SocketException('down');
      },
    );
    await expectLater(
      offline.login(
        baseUrl: defaultPlatformBaseUrl,
        username: 'alice',
        password: 'secret',
        deviceName: 'Pixel',
        platform: 'android',
      ),
      throwsA(
        isA<ApiCallException>().having(
          (ApiCallException error) => error.message,
          'message',
          '连不上平台，请确认手机和平台在同一网络',
        ),
      ),
    );

    final AuthRepository untrusted = _repository(
      store: _MemoryStore(),
      credentials: SessionCredentials(baseUrl: defaultPlatformBaseUrl),
      handler: (http.Request request) async {
        throw const HandshakeException('untrusted');
      },
    );
    await expectLater(
      untrusted.login(
        baseUrl: defaultPlatformBaseUrl,
        username: 'alice',
        password: 'secret',
        deviceName: 'Pixel',
        platform: 'android',
      ),
      throwsA(
        isA<ApiCallException>().having(
          (ApiCallException error) => error.message,
          'message',
          '平台证书不受信任，请使用内测包重新安装',
        ),
      ),
    );
  });

  test(
    'login refuses an http platform address before calling the network',
    () async {
      var called = false;
      final AuthRepository repository = _repository(
        store: _MemoryStore(),
        credentials: SessionCredentials(baseUrl: defaultPlatformBaseUrl),
        handler: (http.Request request) async {
          called = true;
          return http.Response('{}', 500);
        },
      );
      await expectLater(
        repository.login(
          baseUrl: <String>['http', '://192.168.10.144'].join(),
          username: 'alice',
          password: 'secret',
          deviceName: 'Pixel',
          platform: 'android',
        ),
        throwsFormatException,
      );
      expect(called, isFalse);
    },
  );

  test('a 401 renews the session and retries the original request', () async {
    final List<String> order = <String>[];
    final SessionCredentials credentials =
        SessionCredentials(baseUrl: defaultPlatformBaseUrl)
          ..apiToken = _apiToken
          ..sessionToken = _sessionToken
          ..sessionExpiresAt = DateTime.utc(2026, 9, 22, 20)
          ..userId = 'user-1';
    final SessionClient client = _client(
      credentials: credentials,
      now: () => DateTime.utc(2026, 9, 22, 12),
      handler: (http.Request request) async {
        order.add('${request.method} ${request.url.path}');
        if (request.url.path == '/api/v1/pool/instances') {
          if (order
                  .where(
                    (String line) => line.endsWith('/api/v1/pool/instances'),
                  )
                  .length ==
              1) {
            expect(request.headers['authorization'], 'Bearer $_sessionToken');
            return http.Response(_errorBody('AUTH_REQUIRED'), 401);
          }
          expect(request.headers['authorization'], 'Bearer $_newSessionToken');
          return http.Response(_instancesBody(), 200);
        }
        expect(request.url.path, '/api/v1/auth/api-token-session');
        expect(request.headers['authorization'], 'Bearer $_apiToken');
        return http.Response(_exchangeBody(), 201);
      },
    );

    final http.Response response = await client.send(
      method: 'GET',
      path: '/api/v1/pool/instances',
    );

    expect(response.statusCode, 200);
    expect(order, <String>[
      'GET /api/v1/pool/instances',
      'POST /api/v1/auth/api-token-session',
      'GET /api/v1/pool/instances',
    ]);
    expect(credentials.sessionToken, _newSessionToken);
  });

  test('a failed renewal clears the api token and ends the session', () async {
    final _MemoryStore store = _MemoryStore()
      ..values[profileTokenKey('lab')] = _apiToken;
    final SessionCredentials credentials =
        SessionCredentials(baseUrl: defaultPlatformBaseUrl)
          ..profileId = 'lab'
          ..apiToken = _apiToken
          ..sessionToken = _sessionToken
          ..sessionExpiresAt = DateTime.utc(2026, 9, 22, 20);
    final SessionClient client = _client(
      store: store,
      credentials: credentials,
      now: () => DateTime.utc(2026, 9, 22, 12),
      handler: (http.Request request) async {
        if (request.url.path == '/api/v1/auth/api-token-session') {
          expect(request.headers['authorization'], 'Bearer $_apiToken');
          return http.Response(_errorBody('AUTH_REQUIRED'), 401);
        }
        return http.Response(_errorBody('AUTH_REQUIRED'), 401);
      },
    );

    await expectLater(
      client.send(method: 'GET', path: '/api/v1/pool/instances'),
      throwsA(isA<SessionLostException>()),
    );
    expect(credentials.apiToken, isNull);
    expect(credentials.sessionToken, isNull);
    expect(store.values.containsKey(profileTokenKey('lab')), isFalse);
  });

  test('idle renewal releases only sessions this app tracked, then exchanges', () async {
    final List<String> order = <String>[];
    final SessionCredentials credentials =
        SessionCredentials(baseUrl: defaultPlatformBaseUrl)
          ..apiToken = _apiToken
          ..sessionToken = _sessionToken
          ..sessionExpiresAt = DateTime.utc(2026, 9, 22, 12, 20)
          ..trackedControlSessionIds.add(
            '11111111-1111-4111-8111-111111111111',
          );
    final SessionClient client = _client(
      credentials: credentials,
      now: () => DateTime.utc(2026, 9, 22, 12),
      phase: () => RenewalPhase.idle,
      handler: (http.Request request) async {
        order.add(
          '${request.method} ${request.url.path} ${request.headers['authorization']}',
        );
        if (request.method == 'DELETE') {
          expect(
            request.url.path,
            '/api/v1/control-sessions/11111111-1111-4111-8111-111111111111',
          );
          expect(request.headers['authorization'], 'Bearer $_sessionToken');
          return http.Response(_emptyData(), 200);
        }
        if (request.url.path == '/api/v1/auth/api-token-session') {
          expect(request.headers['authorization'], 'Bearer $_apiToken');
          return http.Response(_exchangeBody(), 201);
        }
        expect(request.headers['authorization'], 'Bearer $_newSessionToken');
        return http.Response(_instancesBody(), 200);
      },
    );

    await client.send(method: 'GET', path: '/api/v1/pool/instances');

    expect(order, <String>[
      'DELETE /api/v1/control-sessions/11111111-1111-4111-8111-111111111111 Bearer $_sessionToken',
      'POST /api/v1/auth/api-token-session Bearer $_apiToken',
      'GET /api/v1/pool/instances Bearer $_newSessionToken',
    ]);
    expect(credentials.trackedControlSessionIds, isEmpty);
  });

  test(
    'streaming does not renew even when the session is about to expire',
    () async {
      final List<String> paths = <String>[];
      final SessionCredentials credentials =
          SessionCredentials(baseUrl: defaultPlatformBaseUrl)
            ..apiToken = _apiToken
            ..sessionToken = _sessionToken
            ..sessionExpiresAt = DateTime.utc(2026, 9, 22, 12, 1)
            ..trackedControlSessionIds.add(
              '11111111-1111-4111-8111-111111111111',
            );
      final SessionClient client = _client(
        credentials: credentials,
        now: () => DateTime.utc(2026, 9, 22, 12),
        phase: () => RenewalPhase.streaming,
        handler: (http.Request request) async {
          paths.add(request.url.path);
          expect(request.headers['authorization'], 'Bearer $_sessionToken');
          return http.Response(_instancesBody(), 200);
        },
      );

      await client.send(method: 'GET', path: '/api/v1/pool/instances');

      expect(paths, <String>['/api/v1/pool/instances']);
      expect(credentials.trackedControlSessionIds, hasLength(1));
    },
  );

  test(
    'logout revokes the mobile session and drops the stored api token',
    () async {
      final _MemoryStore store = _MemoryStore()
        ..values[profileTokenKey('lab')] = _apiToken;
      final SessionCredentials credentials =
          SessionCredentials(baseUrl: defaultPlatformBaseUrl)
            ..profileId = 'lab'
            ..apiToken = _apiToken
            ..sessionToken = _sessionToken
            ..sessionExpiresAt = DateTime.utc(2026, 9, 23);
      final AuthRepository repository = _repository(
        store: store,
        credentials: credentials,
        handler: (http.Request request) async {
          expect(request.method, 'POST');
          expect(request.url.path, '/api/v1/auth/mobile/logout');
          expect(request.headers['authorization'], 'Bearer $_sessionToken');
          expect(jsonDecode(request.body), <String, Object?>{
            'apiToken': _apiToken,
          });
          return http.Response('', 204);
        },
      );

      expect(await repository.logout(), isTrue);

      expect(credentials.sessionToken, isNull);
      expect(credentials.apiToken, isNull);
      expect(store.values.containsKey(profileTokenKey('lab')), isFalse);
      expect(store.values.containsKey(apiTokenStorageKey), isFalse);
    },
  );

  test(
    'logout still signs out locally when the platform refuses to revoke',
    () async {
      final _MemoryStore store = _MemoryStore()
        ..values[profileTokenKey('lab')] = _apiToken;
      final SessionCredentials credentials =
          SessionCredentials(baseUrl: defaultPlatformBaseUrl)
            ..profileId = 'lab'
            ..apiToken = _apiToken
            ..sessionToken = _sessionToken
            ..sessionExpiresAt = DateTime.utc(2026, 9, 23);
      final AuthRepository repository = _repository(
        store: store,
        credentials: credentials,
        handler: (http.Request request) async => http.Response(
          '{"error":{"code":"PERMISSION_DENIED","message":"x","retryable":false}}',
          403,
        ),
      );

      expect(await repository.logout(), isFalse);

      expect(credentials.sessionToken, isNull);
      expect(credentials.apiToken, isNull);
      expect(store.values.containsKey(profileTokenKey('lab')), isFalse);
    },
  );
}

Future<void> _seedProfile(_MemoryStore store) async {
  final ProfileRepository profiles = ProfileRepository(store);
  await profiles.save(<ServerProfile>[
    ServerProfile(
      id: 'lab',
      origin: Uri.parse(defaultPlatformBaseUrl),
      displayName: 'Lab',
      anchorSha256: null,
      addedAt: DateTime.utc(2026, 1, 1),
    ),
  ]);
  await profiles.setActive('lab');
}

AuthRepository _repository({
  required _MemoryStore store,
  required SessionCredentials credentials,
  required Future<http.Response> Function(http.Request request) handler,
}) {
  return AuthRepository(
    store: store,
    client: _client(store: store, credentials: credentials, handler: handler),
  );
}

SessionClient _client({
  _MemoryStore? store,
  required SessionCredentials credentials,
  required Future<http.Response> Function(http.Request request) handler,
  DateTime Function()? now,
  RenewalPhase Function()? phase,
}) {
  return SessionClient(
    httpClient: MockClient(handler),
    store: store ?? _MemoryStore(),
    credentials: credentials,
    now: now ?? DateTime.now,
    phase: phase ?? () => RenewalPhase.idle,
  );
}

String _errorBody(String code) => jsonEncode(<String, Object?>{
  'error': <String, Object?>{
    'code': code,
    'message': 'server',
    'retryable': false,
  },
  'meta': <String, String>{'requestId': 'r', 'correlationId': 'c'},
});

Map<String, Object?> _loginBody() => <String, Object?>{
  'apiToken': <String, String>{
    'id': 'token-id',
    'token': _apiToken,
    'expiresAt': '2026-10-22T00:00:00.000Z',
  },
  'session': <String, String>{
    'token': _sessionToken,
    'expiresAt': '2026-09-22T20:00:00.000Z',
  },
  'profile': <String, String>{
    'id': 'user-1',
    'username': 'alice',
    'displayName': 'Alice',
  },
};

String _exchangeBody() => jsonEncode(<String, Object?>{
  'data': <String, Object?>{
    'sessionToken': _newSessionToken,
    'expiresAt': '2026-09-22T20:00:00.000Z',
    'profile': <String, Object?>{
      'id': 'user-1',
      'username': 'alice',
      'nickname': 'Alice',
    },
  },
  'meta': <String, String>{'requestId': 'r', 'correlationId': 'c'},
});

String _instancesBody() => jsonEncode(<String, Object?>{
  'data': <String, Object?>{'instances': <Object?>[]},
  'meta': <String, String>{'requestId': 'r', 'correlationId': 'c'},
});

String _emptyData() => jsonEncode(<String, Object?>{
  'data': <String, Object?>{},
  'meta': <String, String>{'requestId': 'r', 'correlationId': 'c'},
});

class _MemoryStore implements SecureStore {
  final Map<String, String> values = <String, String>{};

  @override
  Future<void> delete(String key) async {
    values.remove(key);
  }

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async {
    values[key] = value;
  }
}
