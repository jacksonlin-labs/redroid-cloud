import 'package:http/http.dart' as http;

import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/diagnostics/rc_log.dart';
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/features/auth/device_name.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_capture.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

class AuthRepository {
  AuthRepository({required this.store, required this.client});

  final SecureStore store;
  final SessionClient client;

  Future<void> login({
    required String baseUrl,
    required String username,
    required String password,
    String? newPassword,
    required String deviceName,
    required String platform,
  }) async {
    final Uri origin = requireHttpsBase(baseUrl);
    client.credentials.baseUrl = origin.toString();
    final String trimmedName = truncateDeviceName(deviceName);
    final httpResponse = await client.send(
      method: 'POST',
      path: '/api/v1/auth/mobile/login',
      authenticated: false,
      allowRenew: false,
      jsonBody: <String, Object?>{
        'username': username,
        'password': password,
        'deviceName': trimmedName.isEmpty ? 'Android' : trimmedName,
        'platform': platform,
        'newPassword': ?newPassword,
      },
    );
    if (httpResponse.statusCode != 200) {
      throw exceptionForResponse(L10n.active, httpResponse);
    }
    await _storeToken(httpResponse, origin);
  }

  Future<void> pair({
    required String baseUrl,
    required String code,
    required String deviceName,
    required String platform,
  }) async {
    final Uri origin = requireHttpsBase(baseUrl);
    client.credentials.baseUrl = origin.toString();
    final String trimmedName = truncateDeviceName(deviceName);
    final httpResponse = await client.send(
      method: 'POST',
      path: '/api/v1/auth/mobile/pair',
      authenticated: false,
      allowRenew: false,
      jsonBody: <String, Object?>{
        'code': code,
        'deviceName': trimmedName.isEmpty ? 'Android' : trimmedName,
        'platform': platform,
      },
    );
    if (httpResponse.statusCode != 200) {
      throw exceptionForResponse(L10n.active, httpResponse);
    }
    await _storeToken(httpResponse, origin);
  }

  Future<void> _storeToken(http.Response httpResponse, Uri origin) async {
    final Map<String, Object?> root = jsonMap(decodeJson(httpResponse.body));
    final Map<String, Object?> apiToken = jsonMap(root['apiToken']);
    final Map<String, Object?> session = jsonMap(root['session']);
    final Map<String, Object?> profile = jsonMap(root['profile']);
    final String token = requiredString(apiToken, 'token');
    client.credentials
      ..apiToken = token
      ..sessionToken = requiredString(session, 'token')
      ..sessionExpiresAt = DateTime.parse(requiredString(session, 'expiresAt'))
      ..userId = requiredString(profile, 'id')
      ..username = requiredString(profile, 'username')
      ..displayName = requiredString(profile, 'displayName');
    final ProfileRepository profiles = ProfileRepository(store);
    ServerProfile? target;
    for (final ServerProfile item in await profiles.load()) {
      if (item.origin.toString() == origin.toString()) target = item;
    }
    if (target == null) return;
    client.credentials.profileId = target.id;
    await profiles.writeToken(target.id, token);
    await profiles.setActive(target.id);
  }

  /// Signs out on this device. Returns whether the platform revoked the API
  /// token; the local credentials are dropped either way, because the user
  /// asked to sign out and a token the server still honours can be removed
  /// from the web console's signed-in devices.
  Future<bool> logout() async {
    final String? apiToken = client.credentials.apiToken;
    bool revoked;
    try {
      // The token goes in the body: a session from a later token exchange has
      // no login audit event the platform could trace back to it.
      final response = await client.send(
        method: 'POST',
        path: '/api/v1/auth/mobile/logout',
        allowRenew: false,
        jsonBody: apiToken == null
            ? null
            : <String, Object?>{'apiToken': apiToken},
      );
      revoked = response.statusCode == 204 || response.statusCode == 401;
      if (!revoked) {
        RcLog.write('auth.mobile.logout status=${response.statusCode}');
      }
    } on Exception catch (error) {
      RcLog.write('auth.mobile.logout failed ${error.runtimeType}');
      revoked = false;
    }
    final String? profileId = client.credentials.profileId;
    client.credentials.clearSecrets();
    client.credentials.profileId = null;
    if (profileId != null && profileId.isNotEmpty) {
      await store.delete(profileTokenKey(profileId));
      await purgeProfileThumbnails(profileId);
    }
    return revoked;
  }
}
