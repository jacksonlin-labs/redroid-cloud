import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/core/theme/brand_theme.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/prefs/profile_prefs.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/me/lock_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

const String biometricOfferKey = 'pref.local.biometricOffer';

Future<void> maybeOfferBiometric(
  BuildContext context,
  WidgetRef ref, {
  required bool requiredByPolicy,
}) async {
  if (!context.mounted) return;
  final SecureStore store = ref.read(secureStoreProvider);
  if (await store.read(biometricOfferKey) == '1') return;
  if (!context.mounted) return;
  final AppLocalizations l10n = AppLocalizations.of(context);
  final MobileConfig? config = ref.read(mobileConfigProvider).asData?.value;
  final String product = config?.branding == null
      ? l10n.appTitle
      : BrandTheme.fromConfig(config?.branding).productName;
  final String title = defaultTargetPlatform == TargetPlatform.iOS
      ? l10n.biometricTitle(product)
      : l10n.biometricTitleAndroid(product);
  await showModalBottomSheet<void>(
    context: context,
    isDismissible: !requiredByPolicy,
    backgroundColor: Colors.transparent,
    builder: (BuildContext sheetContext) {
      return Material(
        color: RcPalette.of(sheetContext).surface,
        borderRadius: const BorderRadius.vertical(
          top: Radius.circular(RcRadius.xl),
        ),
        child: Padding(
          padding: const EdgeInsets.all(RcSpace.lg),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              const Icon(Icons.fingerprint, size: 40),
              const SizedBox(height: RcSpace.md),
              Text(
                requiredByPolicy ? l10n.biometricRequired : title,
                textAlign: TextAlign.center,
                style: RcType.titleL,
              ),
              const SizedBox(height: RcSpace.lg),
              RcPrimaryButton(
                key: const Key('biometric-enable'),
                label: l10n.biometricEnable,
                // "Enable" used to only close the sheet. It now checks the
                // fingerprint once and turns the app lock on for this
                // server profile; a failure is said and the sheet stays.
                onPressed: () async {
                  final BiometricOutcome outcome = await ref
                      .read(biometricAuthProvider)
                      .authenticate(l10n.lockReason);
                  if (!sheetContext.mounted) return;
                  if (outcome != BiometricOutcome.passed) {
                    final String? problem = biometricProblem(l10n, outcome);
                    if (problem != null) {
                      showRcToast(sheetContext, problem, success: false);
                    }
                    return;
                  }
                  await ProfilePrefs(store).write(
                    prefProfileId(ref.read(activeProfileIdProvider)),
                    'appLock',
                    '1',
                  );
                  if (sheetContext.mounted) Navigator.of(sheetContext).pop();
                },
              ),
              if (!requiredByPolicy) ...<Widget>[
                const SizedBox(height: RcSpace.x2),
                RcSecondaryButton(
                  label: l10n.biometricLater,
                  onPressed: () => Navigator.of(sheetContext).pop(),
                ),
              ],
            ],
          ),
        ),
      );
    },
  );
  await store.write(biometricOfferKey, '1');
}
