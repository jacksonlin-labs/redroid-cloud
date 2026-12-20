import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/core/tls/trust_store.dart';
import 'package:redroid_mobile/features/auth/auth_repository.dart';
import 'package:redroid_mobile/features/auth/device_identity.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_capture.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

class AuthSnapshot {
  const AuthSnapshot({
    required this.baseUrl,
    this.userId,
    this.username,
    this.displayName,
    this.errorMessage,
    this.submitting = false,
    this.addressInvalid = false,
    this.passwordChangeRequired = false,
    this.hasProfile = false,
  });

  final String baseUrl;
  final String? userId;
  final String? username;
  final String? displayName;
  final String? errorMessage;
  final bool submitting;
  final bool addressInvalid;
  final bool passwordChangeRequired;
  final bool hasProfile;

  bool get loggedIn => userId != null;

  static AuthSnapshot loggedOut(String baseUrl, {bool hasProfile = false}) =>
      AuthSnapshot(baseUrl: baseUrl, hasProfile: hasProfile);

  AuthSnapshot copyWith({
    String? baseUrl,
    String? userId,
    String? username,
    String? displayName,
    String? errorMessage,
    bool clearError = false,
    bool clearUser = false,
    bool? submitting,
    bool? addressInvalid,
    bool? passwordChangeRequired,
    bool? hasProfile,
  }) {
    return AuthSnapshot(
      baseUrl: baseUrl ?? this.baseUrl,
      userId: clearUser ? null : userId ?? this.userId,
      username: clearUser ? null : username ?? this.username,
      displayName: clearUser ? null : displayName ?? this.displayName,
      errorMessage: clearError ? null : errorMessage ?? this.errorMessage,
      submitting: submitting ?? this.submitting,
      addressInvalid: addressInvalid ?? this.addressInvalid,
      passwordChangeRequired:
          passwordChangeRequired ?? this.passwordChangeRequired,
      hasProfile: hasProfile ?? this.hasProfile,
    );
  }
}

final Provider<AuthRepository> authRepositoryProvider =
    Provider<AuthRepository>((Ref ref) {
      return AuthRepository(
        store: ref.watch(secureStoreProvider),
        client: ref.watch(sessionClientProvider),
      );
    });

final AsyncNotifierProvider<AuthController, AuthSnapshot>
authControllerProvider = AsyncNotifierProvider<AuthController, AuthSnapshot>(
  AuthController.new,
);

class AuthController extends AsyncNotifier<AuthSnapshot> {
  @override
  Future<AuthSnapshot> build() async {
    final SecureStore store = ref.read(secureStoreProvider);
    final SessionCredentials credentials = ref.read(sessionCredentialsProvider);
    await migrateLegacyInstall(store: store);
    final ProfileRepository profiles = ProfileRepository(store);
    final ServerProfile? active = await profiles.active();
    if (active == null) {
      credentials.baseUrl = defaultPlatformBaseUrl;
      return AuthSnapshot.loggedOut(defaultPlatformBaseUrl);
    }
    credentials.baseUrl = active.origin.toString();
    credentials.profileId = active.id;
    final String? token = await profiles.readToken(active.id);
    if (token == null || token.isEmpty) {
      return AuthSnapshot.loggedOut(credentials.baseUrl, hasProfile: true);
    }
    credentials.apiToken = token;
    try {
      await ref.read(sessionClientProvider).restore();
      return _signedIn(credentials);
    } on SessionLostException {
      return AuthSnapshot.loggedOut(credentials.baseUrl, hasProfile: true);
    }
  }

  Future<void> login({
    required String baseUrl,
    required String username,
    required String password,
    String? newPassword,
  }) async {
    final AuthSnapshot current =
        state.asData?.value ?? AuthSnapshot.loggedOut(defaultPlatformBaseUrl);
    state = AsyncData(
      current.copyWith(
        submitting: true,
        clearError: true,
        addressInvalid: false,
      ),
    );
    final DeviceIdentity identity = ref.read(deviceIdentityProvider);
    try {
      await ref
          .read(authRepositoryProvider)
          .login(
            baseUrl: baseUrl,
            username: username,
            password: password,
            newPassword: newPassword,
            deviceName: identity.name,
            platform: identity.platform,
          );
      state = AsyncData(_signedIn(ref.read(sessionCredentialsProvider)));
    } on ApiCallException catch (error) {
      state = AsyncData(
        current.copyWith(
          submitting: false,
          errorMessage: error.code == 'AUTH_PASSWORD_CHANGE_REQUIRED'
              ? null
              : error.message,
          passwordChangeRequired: error.code == 'AUTH_PASSWORD_CHANGE_REQUIRED',
        ),
      );
    } on FormatException {
      state = AsyncData(
        current.copyWith(
          submitting: false,
          clearError: true,
          addressInvalid: true,
        ),
      );
    }
  }

  Future<void> signInWithPair({
    required Uri origin,
    required String code,
  }) async {
    final AuthSnapshot current =
        state.asData?.value ?? AuthSnapshot.loggedOut(origin.toString());
    state = AsyncData(current.copyWith(submitting: true, clearError: true));
    final DeviceIdentity identity = ref.read(deviceIdentityProvider);
    try {
      await ref
          .read(authRepositoryProvider)
          .pair(
            baseUrl: origin.toString(),
            code: code,
            deviceName: identity.name,
            platform: identity.platform,
          );
      state = AsyncData(_signedIn(ref.read(sessionCredentialsProvider)));
    } on ApiCallException catch (error) {
      state = AsyncData(
        current.copyWith(submitting: false, errorMessage: error.message),
      );
      rethrow;
    }
  }

  Future<void> logout() async {
    final bool revoked = await ref.read(authRepositoryProvider).logout();
    await markLoggedOut();
    if (!revoked) {
      final AuthSnapshot? current = state.asData?.value;
      if (current != null) {
        state = AsyncData(
          current.copyWith(errorMessage: L10n.active.logoutNotRevoked),
        );
      }
    }
  }

  Future<void> markLoggedOut() async {
    final SecureStore store = ref.read(secureStoreProvider);
    final ServerProfile? active = await ProfileRepository(store).active();
    final String base =
        active?.origin.toString() ??
        state.asData?.value.baseUrl ??
        ref.read(sessionCredentialsProvider).baseUrl;
    ref.read(sessionCredentialsProvider).clearSecrets();
    if (active != null) {
      await store.delete(profileTokenKey(active.id));
    }
    state = AsyncData(AuthSnapshot.loggedOut(base, hasProfile: active != null));
    if (active != null) await purgeProfileThumbnails(active.id);
  }

  AuthSnapshot _signedIn(SessionCredentials credentials) {
    return AuthSnapshot(
      baseUrl: credentials.baseUrl,
      userId: credentials.userId,
      username: credentials.username,
      displayName: credentials.displayName,
      hasProfile: true,
    );
  }
}
