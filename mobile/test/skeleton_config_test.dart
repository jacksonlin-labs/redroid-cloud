import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('pubspec pins 01 §3.1 packages without caret ranges', () {
    final String pubspec = File('pubspec.yaml').readAsStringSync();
    const Map<String, String> pinned = <String, String>{
      'flutter_webrtc': '1.6.2+hotfix.3',
      'flutter_riverpod': '3.4.3',
      'go_router': '18.0.1',
      'flutter_secure_storage': '11.2.0',
      'http': '1.6.0',
      'wakelock_plus': '1.8.0',
    };
    for (final MapEntry<String, String> entry in pinned.entries) {
      expect(
        pubspec.contains('${entry.key}: ${entry.value}'),
        isTrue,
        reason: '${entry.key} must be exactly ${entry.value}',
      );
      expect(
        pubspec.contains('${entry.key}: ^'),
        isFalse,
        reason: '${entry.key} must not use a caret range',
      );
    }
  });

  test('analysis_options enables the extra lints required by MB-T1', () {
    final String yaml = File('analysis_options.yaml').readAsStringSync();
    const List<String> extra = <String>[
      'always_declare_return_types',
      'avoid_dynamic_calls',
      'prefer_final_locals',
      'unawaited_futures',
    ];
    for (final String lint in extra) {
      expect(yaml.contains('$lint: true'), isTrue, reason: lint);
    }
  });

  test('Android minSdk is 29 and applicationId is cloud.redroid.mobile', () {
    final String gradle = File('android/app/build.gradle.kts')
        .readAsStringSync();
    expect(gradle.contains('minSdk = 29'), isTrue);
    expect(gradle.contains('applicationId = "cloud.redroid.mobile"'), isTrue);
  });

  test(
    'Android display name is 云手机 and only the three allowed permissions',
    () {
      final String manifest = File('android/app/src/main/AndroidManifest.xml')
          .readAsStringSync();
      expect(manifest.contains('android:label="云手机"'), isTrue);
      expect(manifest.contains('android.permission.INTERNET'), isTrue);
      expect(
        manifest.contains('android.permission.ACCESS_NETWORK_STATE'),
        isTrue,
      );
      expect(manifest.contains('android.permission.WAKE_LOCK'), isTrue);
      expect(manifest.contains('android.permission.CAMERA'), isTrue);
      expect(
        manifest.contains('android.permission.REQUEST_INSTALL_PACKAGES'),
        isTrue,
      );
      expect(manifest.contains('RECORD_AUDIO'), isFalse);
    },
  );

  test(
    'iOS deployment target is 16.0 and bundle id is cloud.redroid.mobile',
    () {
      final String pbxproj = File('ios/Runner.xcodeproj/project.pbxproj')
          .readAsStringSync();
      expect(pbxproj.contains('IPHONEOS_DEPLOYMENT_TARGET = 16.0;'), isTrue);
      expect(pbxproj.contains('IPHONEOS_DEPLOYMENT_TARGET = 15.0;'), isFalse);
      expect(
        pbxproj.contains('PRODUCT_BUNDLE_IDENTIFIER = cloud.redroid.mobile;'),
        isTrue,
      );
    },
  );

  test('iOS display name is 云手机', () {
    final String plist = File('ios/Runner/Info.plist').readAsStringSync();
    expect(plist.contains('<string>云手机</string>'), isTrue);
    expect(plist.contains('NSAppTransportSecurity'), isFalse);
  });
}
