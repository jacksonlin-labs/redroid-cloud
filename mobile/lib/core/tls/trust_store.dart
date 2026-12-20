import 'dart:convert';
import 'dart:typed_data';

import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/core/tls/fingerprint.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';

Future<ServerProfile?> migrateLegacyInstall({
  required SecureStore store,
  Uint8List? bundledCaPem,
  DateTime Function()? now,
  String Function()? newId,
}) async {
  final String? base = await store.read(platformBaseUrlKey);
  final String? token = await store.read(apiTokenStorageKey);
  if (base == null || base.isEmpty || token == null || token.isEmpty) {
    return null;
  }
  final Uri origin = requireHttpsBase(base);
  final ProfileRepository repository = ProfileRepository(store);
  final List<ServerProfile> existing = await repository.load();
  ServerProfile? match;
  for (final ServerProfile profile in existing) {
    if (profile.origin.toString() == origin.toString()) match = profile;
  }
  final _ParsedAnchor? anchor = _anchorFromBundled(bundledCaPem);
  final ServerProfile profile;
  if (match == null) {
    if (existing.length >= maxServerProfiles) {
      throw StateError('server profile limit');
    }
    profile = ServerProfile(
      id: (newId ?? newServerProfileId)(),
      origin: origin,
      displayName: defaultProfileName,
      anchorSha256: anchor?.sha256,
      addedAt: (now ?? DateTime.now)().toUtc(),
    );
  } else {
    profile = ServerProfile(
      id: match.id,
      origin: match.origin,
      displayName: match.displayName,
      anchorSha256: anchor?.sha256 ?? match.anchorSha256,
      addedAt: match.addedAt,
    );
  }
  final List<ServerProfile> next = match == null
      ? <ServerProfile>[...existing, profile]
      : <ServerProfile>[
          for (final ServerProfile item in existing)
            if (item.id == profile.id) profile else item,
        ];
  await repository.save(next);
  if (anchor != null) await repository.writeAnchor(profile.id, anchor.pem);
  await repository.writeToken(profile.id, token);
  await repository.setActive(profile.id);
  await store.delete(platformBaseUrlKey);
  await store.delete(apiTokenStorageKey);
  return profile;
}

class _ParsedAnchor {
  const _ParsedAnchor({required this.pem, required this.sha256});

  final String pem;
  final String sha256;
}

_ParsedAnchor? _anchorFromBundled(Uint8List? bundledCaPem) {
  if (bundledCaPem == null || bundledCaPem.isEmpty) return null;
  final String pem = utf8.decode(bundledCaPem);
  final String? sha = anchorSha256FromPem(pem);
  if (sha == null) return null;
  return _ParsedAnchor(pem: pem, sha256: sha);
}
