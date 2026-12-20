import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/features/auth/device_name.dart';

class DeviceIdentity {
  const DeviceIdentity({required this.name, required this.platform});

  final String name;
  final String platform;
}

const MethodChannel deviceChannel = MethodChannel(
  'cloud.redroid.mobile/device',
);

final Provider<DeviceIdentity> deviceIdentityProvider =
    Provider<DeviceIdentity>(
      (Ref ref) => const DeviceIdentity(name: 'Android', platform: 'android'),
    );

Future<DeviceIdentity> resolveDeviceIdentity() async {
  final bool ios = Platform.isIOS;
  final String platform = ios ? 'ios' : 'android';
  String raw = ios ? 'iPhone' : 'Android';
  try {
    final String? reported = await deviceChannel.invokeMethod<String>(
      'deviceName',
    );
    if (reported != null && reported.trim().isNotEmpty) raw = reported;
  } on MissingPluginException {
    raw = ios ? 'iPhone' : 'Android';
  } on PlatformException {
    raw = ios ? 'iPhone' : 'Android';
  }
  final String name = truncateDeviceName(raw);
  return DeviceIdentity(
    name: name.isEmpty ? (ios ? 'iPhone' : 'Android') : name,
    platform: platform,
  );
}

/// Hardware model (Android `Build.MODEL`, iOS `utsname.machine` such as
/// `iPhone14,5`) — not the user-chosen device name, which can hold a
/// person's name.
Future<String> deviceModel() async {
  try {
    final String? model = await deviceChannel.invokeMethod<String>(
      'deviceModel',
    );
    return model == null || model.trim().isEmpty ? 'unknown' : model.trim();
  } on MissingPluginException {
    return 'unknown';
  } on PlatformException {
    return 'unknown';
  }
}
