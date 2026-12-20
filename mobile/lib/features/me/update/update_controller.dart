import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';

export 'package:redroid_mobile/core/config/mobile_config_provider.dart'
    show mobileConfigProvider;

final Provider<int> localBuildProvider = Provider<int>((Ref ref) => 1);

final Provider<bool> updateRequiredProvider = Provider<bool>((Ref ref) {
  final MobileConfig? config = ref.watch(mobileConfigProvider).asData?.value;
  if (config == null) return false;
  return isBelowMinimum(
    local: ref.watch(localBuildProvider),
    minimum: config.minAppBuild,
  );
});

final Provider<bool> updateAvailableProvider = Provider<bool>((Ref ref) {
  final MobileRelease? release = ref
      .watch(mobileConfigProvider)
      .asData
      ?.value
      .release;
  if (release == null) return false;
  return isNewerBuild(
    local: ref.watch(localBuildProvider),
    remote: release.buildNumber,
  );
});

abstract final class ApkInstaller {
  static const MethodChannel channel = MethodChannel('rc/installer');

  static Future<void> install(String path) async {
    try {
      await channel.invokeMethod<void>('installApk', <String, String>{
        'path': path,
      });
    } on MissingPluginException {
      return;
    } on PlatformException {
      return;
    }
  }
}
