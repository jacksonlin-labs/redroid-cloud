import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:redroid_mobile/app.dart';
import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/features/auth/device_identity.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';

void main() {
  testWidgets('login failure stays on the login page with the mapped copy', (
    WidgetTester tester,
  ) async {
    final _MemoryStore store = _MemoryStore();
    await _seedProfile(store);
    await tester.pumpWidget(
      _app(
        store: store,
        client: MockClient((http.Request request) async {
          return http.Response(_error('INVALID_CREDENTIALS'), 401);
        }),
      ),
    );
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const ValueKey<String>('login-username')),
      'alice',
    );
    await tester.enterText(
      find.byKey(const ValueKey<String>('login-password')),
      'secret',
    );
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey<String>('login-submit')));
    await tester.pumpAndSettle();

    expect(find.text('账号或密码错误'), findsOneWidget);
    expect(find.byKey(const Key('devices-view-toggle')), findsNothing);
  });

  testWidgets('a renewal that returns 401 sends the user back to login', (
    WidgetTester tester,
  ) async {
    final _MemoryStore store = _MemoryStore()
      ..values[platformBaseUrlKey] = defaultPlatformBaseUrl
      ..values[apiTokenStorageKey] = 'rdp_api_token_value_0123456789abcdef';
    var exchanges = 0;
    await tester.pumpWidget(
      _app(
        store: store,
        client: MockClient((http.Request request) async {
          if (request.url.path == '/api/v1/auth/api-token-session') {
            exchanges += 1;
            if (exchanges == 1) return http.Response(_exchange(), 201);
            return http.Response(_error('AUTH_REQUIRED'), 401);
          }
          return http.Response(_error('AUTH_REQUIRED'), 401);
        }),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey<String>('login-submit')), findsOneWidget);
    expect(find.byKey(const Key('devices-view-toggle')), findsNothing);
    expect(store.values.containsKey(apiTokenStorageKey), isFalse);
    expect(store.values.containsKey(platformBaseUrlKey), isFalse);
    expect(
      store.values.keys.where((String key) => key.endsWith('.apiToken')),
      isEmpty,
    );
  });

  testWidgets('a successful login opens the empty device list', (
    WidgetTester tester,
  ) async {
    final _MemoryStore store = _MemoryStore();
    await _seedProfile(store);
    await tester.pumpWidget(
      _app(
        store: store,
        client: MockClient((http.Request request) async {
          if (request.url.path == '/api/v1/auth/mobile/login') {
            return http.Response(_login(), 200);
          }
          if (request.url.path == '/api/v1/pool/instances') {
            return http.Response(_emptyList('instances'), 200);
          }
          return http.Response(_emptyList('sessions'), 200);
        }),
      ),
    );
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const ValueKey<String>('login-username')),
      'alice',
    );
    await tester.enterText(
      find.byKey(const ValueKey<String>('login-password')),
      'secret',
    );
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey<String>('login-submit')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('devices-view-toggle')), findsOneWidget);
    expect(find.text('还没有分配给你的云手机'), findsOneWidget);
    expect(
      store.values[profileTokenKey('lab')],
      'rdp_api_token_value_0123456789abcdef',
    );
    expect(store.values.containsKey(apiTokenStorageKey), isFalse);
  });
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

Widget _app({required _MemoryStore store, required http.Client client}) {
  return ProviderScope(
    overrides: [
      secureStoreProvider.overrideWithValue(store),
      httpClientProvider.overrideWithValue(client),
      deviceIdentityProvider.overrideWithValue(
        const DeviceIdentity(name: 'Pixel', platform: 'android'),
      ),
    ],
    child: const RedroidApp(),
  );
}

String _error(String code) => jsonEncode(<String, Object?>{
  'error': <String, Object?>{
    'code': code,
    'message': 'server',
    'retryable': false,
  },
  'meta': <String, String>{'requestId': 'r', 'correlationId': 'c'},
});

String _login() => jsonEncode(<String, Object?>{
  'apiToken': <String, String>{
    'id': 'token-id',
    'token': 'rdp_api_token_value_0123456789abcdef',
    'expiresAt': '2099-10-22T00:00:00.000Z',
  },
  'session': <String, String>{
    'token': 'session-token-value-0123456789abcdef',
    'expiresAt': '2099-10-22T00:00:00.000Z',
  },
  'profile': <String, String>{
    'id': 'user-1',
    'username': 'alice',
    'displayName': 'Alice',
  },
});

String _exchange() => jsonEncode(<String, Object?>{
  'data': <String, Object?>{
    'sessionToken': 'renewed-session-token-0123456789abcd',
    'expiresAt': '2099-09-23T00:00:00.000Z',
    'profile': <String, Object?>{
      'id': 'user-1',
      'username': 'alice',
      'nickname': 'Alice',
    },
  },
  'meta': <String, String>{'requestId': 'r', 'correlationId': 'c'},
});

String _emptyList(String key) => jsonEncode(<String, Object?>{
  'data': <String, Object?>{key: <Object?>[]},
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
