import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:local_auth/local_auth.dart';

/// What a biometric check ended with. The lock page and the "app lock"
/// switch need to tell a cancel (try again) from "this phone cannot do it"
/// (say why, never trap the user).
enum BiometricOutcome {
  passed,
  failed,
  canceled,
  lockedOut,
  notSetUp,
  unavailable,
}

abstract interface class BiometricAuth {
  Future<BiometricOutcome> authenticate(String reason);
}

class LocalBiometricAuth implements BiometricAuth {
  @override
  Future<BiometricOutcome> authenticate(String reason) async {
    try {
      final bool ok = await LocalAuthentication().authenticate(
        localizedReason: reason,
        // The system prompt offers the lock-screen PIN when there is no
        // fingerprint, so a phone without biometrics can still unlock.
        biometricOnly: false,
      );
      return ok ? BiometricOutcome.passed : BiometricOutcome.failed;
    } on LocalAuthException catch (error) {
      return switch (error.code) {
        LocalAuthExceptionCode.userCanceled ||
        LocalAuthExceptionCode.systemCanceled ||
        LocalAuthExceptionCode.timeout ||
        LocalAuthExceptionCode.authInProgress => BiometricOutcome.canceled,
        LocalAuthExceptionCode.temporaryLockout ||
        LocalAuthExceptionCode.biometricLockout => BiometricOutcome.lockedOut,
        LocalAuthExceptionCode.noCredentialsSet ||
        LocalAuthExceptionCode.noBiometricsEnrolled =>
          BiometricOutcome.notSetUp,
        _ => BiometricOutcome.unavailable,
      };
    } on PlatformException {
      return BiometricOutcome.unavailable;
    }
  }
}

final Provider<BiometricAuth> biometricAuthProvider = Provider<BiometricAuth>(
  (Ref ref) => LocalBiometricAuth(),
);
