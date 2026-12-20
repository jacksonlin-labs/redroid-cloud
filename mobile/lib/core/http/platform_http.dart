import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'package:redroid_mobile/core/server/server_profile.dart';

const String bundledCaAsset = 'assets/tls/platform-ca.pem';

/// System trust anchors, plus the LAN CA when the build embedded one.
/// Certificate checks stay at the platform default.
HttpClient createPlatformHttpClient({Uint8List? extraCaPem}) {
  final SecurityContext context = SecurityContext(withTrustedRoots: true);
  if (extraCaPem != null) {
    context.setTrustedCertificatesBytes(extraCaPem);
  }
  return HttpClient(context: context);
}

abstract final class PlatformHttp {
  static HttpClient forProfile(ServerProfile profile, {Uint8List? anchorPem}) {
    final SecurityContext context = SecurityContext(withTrustedRoots: true);
    if (profile.anchorSha256 != null &&
        anchorPem != null &&
        anchorPem.isNotEmpty) {
      context.setTrustedCertificatesBytes(anchorPem);
    }
    return HttpClient(context: context);
  }
}

Future<Uint8List?> loadBundledCa(AssetBundle bundle) async {
  try {
    final ByteData data = await bundle.load(bundledCaAsset);
    return data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes);
  } on FlutterError {
    return null;
  }
}
