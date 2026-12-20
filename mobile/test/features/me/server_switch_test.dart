import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/prefs/profile_prefs.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/devices_controller.dart';

void main() {
  test('switching the server rebuilds the device list', () async {
    var loads = 0;
    final ProviderContainer container = ProviderContainer(
      overrides: [
        secureStoreProvider.overrideWithValue(_Store()),
        httpClientProvider.overrideWithValue(
          MockClient((http.Request request) async {
            loads += 1;
            final String field = request.url.path.endsWith('instances')
                ? 'instances'
                : 'sessions';
            return http.Response(
              jsonEncode(<String, Object?>{
                'data': <String, Object?>{field: <Object?>[]},
              }),
              200,
            );
          }),
        ),
      ],
    );
    addTearDown(container.dispose);
    final ProviderSubscription<AsyncValue<DevicesState>> sub = container.listen(
      devicesControllerProvider,
      (AsyncValue<DevicesState>? _, AsyncValue<DevicesState> _) {},
    );
    addTearDown(sub.close);
    await container.read(devicesControllerProvider.future);
    final int afterFirst = loads;
    container.read(activeProfileIdProvider.notifier).select('profile-b');
    await container.read(devicesControllerProvider.future);
    expect(loads, greaterThan(afterFirst));
  });

  test('preferences use the profile key', () async {
    final _Store store = _Store();
    final ProfilePrefs prefs = ProfilePrefs(store);
    await prefs.write('profile-1', 'quality', 'high');
    expect(store.values['pref.profile-1.quality'], 'high');
    expect(await prefs.read('profile-1', 'quality'), 'high');
  });
}

class _Store implements SecureStore {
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
