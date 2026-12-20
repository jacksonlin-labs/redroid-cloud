import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/core/tls/fingerprint.dart';
import 'package:redroid_mobile/core/tls/trust_store.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';

import '../tls/live_cert.dart';

void main() {
  test('profiles round-trip and stop at five', () async {
    final _MemoryStore store = _MemoryStore();
    final ProfileRepository repository = ProfileRepository(store);
    final List<ServerProfile> profiles = <ServerProfile>[
      for (int index = 0; index < maxServerProfiles; index++)
        _profile('profile-$index', 'https://10.0.0.$index'),
    ];
    await repository.save(profiles);
    final List<ServerProfile> loaded = await repository.load();
    expect(loaded, hasLength(5));
    expect(loaded.first.id, 'profile-0');
    expect(loaded.first.origin.toString(), 'https://10.0.0.0');
    expect(loaded.first.anchorSha256, isNull);
    await repository.writeToken('profile-0', 'token-0');
    await repository.writeAnchor('profile-0', 'pem');
    await repository.setActive('profile-0');
    expect((await repository.active())?.id, 'profile-0');
    expect(await repository.readToken('profile-0'), 'token-0');

    expect(
      () => repository.save(<ServerProfile>[
        ...profiles,
        _profile('profile-5', 'https://10.0.0.5'),
      ]),
      throwsStateError,
    );
    expect(await repository.load(), hasLength(5));
    expect(
      () => repository.save(<ServerProfile>[
        _profile('a', 'https://10.0.0.9'),
        _profile('b', 'https://10.0.0.9'),
      ]),
      throwsStateError,
    );

    await repository.deleteProfile('profile-0');
    expect(await repository.readToken('profile-0'), isNull);
    expect(await repository.readAnchor('profile-0'), isNull);
    expect(await store.read(activeProfileIdKey), isNull);
    expect(await repository.load(), hasLength(4));
  });

  test('legacy keys become one profile and the token moves', () async {
    final IssuedCertificate certificate = await issueLoopbackCertificate();
    addTearDown(certificate.delete);
    final _MemoryStore store = _MemoryStore()
      ..values[platformBaseUrlKey] = 'https://192.168.10.144/'
      ..values[apiTokenStorageKey] = 'legacy-token';
    final ServerProfile? created = await migrateLegacyInstall(
      store: store,
      bundledCaPem: Uint8List.fromList(utf8.encode(certificate.certificatePem)),
      now: () => DateTime.utc(2026, 9, 26),
      newId: () => '11111111-1111-4111-8111-111111111111',
    );
    expect(created, isNotNull);
    expect(created!.id, '11111111-1111-4111-8111-111111111111');
    expect(created.origin.toString(), 'https://192.168.10.144');
    expect(created.displayName, defaultProfileName);
    expect(
      created.anchorSha256,
      anchorSha256FromPem(certificate.certificatePem),
    );
    expect(await store.read(platformBaseUrlKey), isNull);
    expect(await store.read(apiTokenStorageKey), isNull);
    final ProfileRepository repository = ProfileRepository(store);
    expect(await repository.load(), hasLength(1));
    expect(await repository.readToken(created.id), 'legacy-token');
    expect(
      await repository.readAnchor(created.id),
      contains('BEGIN CERTIFICATE'),
    );
    expect((await repository.active())?.id, created.id);

    expect(
      await migrateLegacyInstall(store: store, bundledCaPem: null),
      isNull,
    );
    expect(await repository.load(), hasLength(1));

    store.values[platformBaseUrlKey] = 'https://192.168.10.144';
    store.values[apiTokenStorageKey] = 'replaced-token';
    await migrateLegacyInstall(store: store, bundledCaPem: null);
    expect(await repository.load(), hasLength(1));
    expect(await repository.readToken(created.id), 'replaced-token');
    expect(await store.read(apiTokenStorageKey), isNull);
  });

  test('a single legacy key does not create a profile', () async {
    final _MemoryStore store = _MemoryStore()
      ..values[apiTokenStorageKey] = 'legacy-token';
    expect(await migrateLegacyInstall(store: store), isNull);
    expect(await ProfileRepository(store).load(), isEmpty);
    expect(await store.read(apiTokenStorageKey), 'legacy-token');
  });
}

ServerProfile _profile(String id, String origin) {
  return ServerProfile(
    id: id,
    origin: Uri.parse(origin),
    displayName: defaultProfileName,
    anchorSha256: null,
    addedAt: DateTime.utc(2026, 9, 26),
  );
}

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
