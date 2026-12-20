import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';

/// Platform mobile config. Refreshes when auth changes, the active profile
/// changes, or the app returns to the foreground (the shell invalidates it).
class MobileConfigController extends AsyncNotifier<MobileConfig> {
  @override
  Future<MobileConfig> build() async {
    ref.watch(activeProfileIdProvider);
    final AsyncValue<AuthSnapshot> auth = ref.watch(authControllerProvider);
    if (auth.isLoading) {
      try {
        await ref.read(authControllerProvider.future);
      } on Object {
        return _cached();
      }
    }
    return _load();
  }

  Future<MobileConfig> _load() async {
    final SecureStore store = ref.read(secureStoreProvider);
    await _bindActiveProfile();
    final String? profileId = ref.read(sessionCredentialsProvider).profileId;
    try {
      final response = await ref
          .read(sessionClientProvider)
          .send(
            method: 'GET',
            path: '/api/v1/mobile/config',
            authenticated: false,
          );
      if (response.statusCode == 404) {
        return const MobileConfig(apiVersion: 1, compatibleMode: true);
      }
      if (response.statusCode != 200) return await _cached();
      final Map<String, Object?> body = unwrapConfig(
        jsonMap(decodeJson(response.body)),
      );
      if (profileId != null && profileId.isNotEmpty) {
        await store.write(profileConfigKey(profileId), jsonEncode(body));
      }
      return MobileConfig.fromJson(body);
    } on Object {
      return _cached();
    }
  }

  Future<void> _bindActiveProfile() async {
    final ServerProfile? active = await ProfileRepository(
      ref.read(secureStoreProvider),
    ).active();
    if (active == null) return;
    final SessionCredentials credentials = ref.read(sessionCredentialsProvider);
    credentials.baseUrl = active.origin.toString();
    credentials.profileId = active.id;
  }

  Future<MobileConfig> _cached() async {
    final String? profileId = ref.read(sessionCredentialsProvider).profileId;
    if (profileId == null || profileId.isEmpty) return MobileConfig.fallback;
    final String? raw = await ref
        .read(secureStoreProvider)
        .read(profileConfigKey(profileId));
    if (raw == null || raw.isEmpty) return MobileConfig.fallback;
    try {
      return MobileConfig.fromJson(jsonMap(decodeJson(raw)));
    } on FormatException {
      return MobileConfig.fallback;
    }
  }
}

final AsyncNotifierProvider<MobileConfigController, MobileConfig>
mobileConfigProvider =
    AsyncNotifierProvider<MobileConfigController, MobileConfig>(
      MobileConfigController.new,
    );

/// What the token grants, and what the account holds that the token lacks.
class SessionScopes {
  const SessionScopes({
    this.granted = const <String>{},
    this.missing = const <String>{},
  });

  /// Effective permissions (`profile.permissions`).
  final Set<String> granted;

  /// `mobileScopesMissing`: a 0.7 token issued before scope v2. Empty on
  /// platforms that do not send it.
  final Set<String> missing;
}

/// From GET /api/v1/auth/session.
class SessionPermissionsController extends AsyncNotifier<SessionScopes> {
  @override
  Future<SessionScopes> build() async {
    final AsyncValue<AuthSnapshot> auth = ref.watch(authControllerProvider);
    final AuthSnapshot? snapshot = auth.asData?.value;
    if (snapshot == null || !snapshot.loggedIn) return const SessionScopes();
    try {
      final response = await ref
          .read(sessionClientProvider)
          .send(method: 'GET', path: '/api/v1/auth/session');
      if (response.statusCode != 200) return const SessionScopes();
      final Map<String, Object?> root = jsonMap(decodeJson(response.body));
      return SessionScopes(
        granted: permissionsFromSession(root),
        missing: missingScopesFromSession(root),
      );
    } on Object {
      return const SessionScopes();
    }
  }
}

final AsyncNotifierProvider<SessionPermissionsController, SessionScopes>
sessionPermissionsProvider =
    AsyncNotifierProvider<SessionPermissionsController, SessionScopes>(
      SessionPermissionsController.new,
    );

Set<String> permissionsFromSession(Map<String, Object?> root) {
  final Object? data = root['data'];
  final Map<String, Object?> body = data is Map ? jsonMap(data) : root;
  final Object? profile = body['profile'];
  if (profile is! Map) return const <String>{};
  final Object? raw = jsonMap(profile)['permissions'];
  if (raw is! List) return const <String>{};
  return <String>{
    for (final Object? item in raw)
      if (item is String) item,
  };
}

Set<String> missingScopesFromSession(Map<String, Object?> root) {
  final Object? data = root['data'];
  final Map<String, Object?> body = data is Map ? jsonMap(data) : root;
  final Object? raw = body['mobileScopesMissing'];
  if (raw is! List) return const <String>{};
  return <String>{
    for (final Object? item in raw)
      if (item is String) item,
  };
}
