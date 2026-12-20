import 'dart:convert';
import 'dart:typed_data';

import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_capture.dart';

const String profilesStorageKey = 'mobile.profiles.v1';
const String activeProfileIdKey = 'mobile.activeProfileId';

String profileAnchorKey(String id) => 'mobile.profile.$id.anchor';

String profileTokenKey(String id) => 'mobile.profile.$id.apiToken';

String profileConfigKey(String id) => 'mobile.profile.$id.config';

/// Control sessions this phone opened on the profile's platform (JSON list).
String profileControlSessionsKey(String id) =>
    'mobile.profile.$id.controlSessions';

class ProfileRepository {
  ProfileRepository(this.store);

  final SecureStore store;

  /// Bumped on every profile or anchor write in this process, so clients
  /// bound to a profile's trust anchor know to rebuild.
  static int revision = 0;

  Future<List<ServerProfile>> load() async {
    final String? raw = await store.read(profilesStorageKey);
    if (raw == null || raw.isEmpty) return const <ServerProfile>[];
    final List<Object?> items = jsonList(decodeJson(raw));
    return <ServerProfile>[
      for (final Object? item in items) ServerProfile.fromJson(jsonMap(item)),
    ];
  }

  Future<void> save(List<ServerProfile> profiles) async {
    if (profiles.length > maxServerProfiles) {
      throw StateError('server profile limit');
    }
    final Set<String> origins = <String>{};
    for (final ServerProfile profile in profiles) {
      if (!origins.add(profile.origin.toString())) {
        throw StateError('duplicate server origin');
      }
    }
    final String encoded = jsonEncode(<Object?>[
      for (final ServerProfile profile in profiles) profile.toJson(),
    ]);
    await store.write(profilesStorageKey, encoded);
    revision += 1;
  }

  Future<ServerProfile?> active() async {
    final List<ServerProfile> profiles = await load();
    if (profiles.isEmpty) return null;
    final String? id = await store.read(activeProfileIdKey);
    if (id != null) {
      for (final ServerProfile profile in profiles) {
        if (profile.id == id) return profile;
      }
    }
    if (profiles.length == 1) return profiles.first;
    return null;
  }

  Future<void> setActive(String id) async {
    final List<ServerProfile> profiles = await load();
    for (final ServerProfile profile in profiles) {
      if (profile.id == id) {
        await store.write(activeProfileIdKey, id);
        return;
      }
    }
    throw StateError('unknown profile');
  }

  Future<void> writeAnchor(String id, String pem) async {
    await store.write(profileAnchorKey(id), pem);
    revision += 1;
  }

  Future<String?> readAnchor(String id) => store.read(profileAnchorKey(id));

  Future<Uint8List?> readAnchorBytes(String id) async {
    final String? pem = await readAnchor(id);
    if (pem == null || pem.isEmpty) return null;
    return Uint8List.fromList(utf8.encode(pem));
  }

  Future<void> writeToken(String id, String token) =>
      store.write(profileTokenKey(id), token);

  Future<String?> readToken(String id) => store.read(profileTokenKey(id));

  Future<void> deleteProfile(String id) async {
    final List<ServerProfile> profiles = await load();
    final List<ServerProfile> remaining = <ServerProfile>[
      for (final ServerProfile profile in profiles)
        if (profile.id != id) profile,
    ];
    if (remaining.length == profiles.length) return;
    await save(remaining);
    await store.delete(profileAnchorKey(id));
    await store.delete(profileTokenKey(id));
    final String? activeId = await store.read(activeProfileIdKey);
    if (activeId == id) await store.delete(activeProfileIdKey);
    await purgeProfileThumbnails(id);
  }
}
