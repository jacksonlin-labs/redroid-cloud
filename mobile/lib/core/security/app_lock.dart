import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/prefs/profile_prefs.dart';
import 'package:redroid_mobile/core/security/mobile_policy.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';

export 'package:redroid_mobile/core/security/mobile_policy.dart';

final Provider<MobilePolicy> mobilePolicyProvider = Provider<MobilePolicy>((
  Ref ref,
) {
  // `.value`, not `.asData`: the config reloads on every resume, and a
  // policy that blinks back to the default while loading would release
  // anything it enforces (screen capture, the biometric lock).
  return ref.watch(mobileConfigProvider).value?.policy ?? const MobilePolicy();
});

class AppLockController extends Notifier<bool> {
  DateTime? _hiddenAt;

  @override
  bool build() => false;

  void noteBackground(DateTime now) {
    _hiddenAt = now;
  }

  void noteForeground({
    required DateTime now,
    required bool enabled,
    required Duration idle,
  }) {
    final DateTime? hidden = _hiddenAt;
    _hiddenAt = null;
    if (shouldLock(
      enabled: enabled,
      coldStart: false,
      background: hidden == null ? Duration.zero : now.difference(hidden),
      idle: idle,
    )) {
      state = true;
    }
  }

  void lock() => state = true;

  void unlock() => state = false;
}

final NotifierProvider<AppLockController, bool> appLockProvider =
    NotifierProvider<AppLockController, bool>(AppLockController.new);

bool shouldLock({
  required bool enabled,
  required bool coldStart,
  required Duration background,
  required Duration idle,
}) {
  if (!enabled) return false;
  if (coldStart) return true;
  return background >= idle;
}

Future<bool> lockEnabled({
  required SecureStore store,
  required String? profileId,
  required MobilePolicy policy,
}) async {
  if (policy.requireBiometric) return true;
  final String? stored = await ProfilePrefs(store)
      .read(prefProfileId(profileId), 'appLock');
  return stored == '1';
}

Future<Duration> lockIdle({
  required SecureStore store,
  required String? profileId,
  required MobilePolicy policy,
}) async {
  final int? minutesFromPolicy = policy.idleLockMinutes;
  if (minutesFromPolicy != null && minutesFromPolicy > 0) {
    return Duration(minutes: minutesFromPolicy);
  }
  final String? stored = await ProfilePrefs(store)
      .read(prefProfileId(profileId), 'idleLockMinutes');
  final int minutes = int.tryParse(stored ?? '') ?? 5;
  return Duration(minutes: minutes);
}
