import 'dart:io';

import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/security/mobile_policy.dart';
import 'package:redroid_mobile/core/tls/fingerprint.dart';

class UpdateChecksumMismatch implements Exception {
  const UpdateChecksumMismatch();
}

class MobileRelease {
  const MobileRelease({
    required this.version,
    required this.buildNumber,
    required this.fileName,
    required this.sha256,
    required this.sizeBytes,
    required this.notes,
    required this.url,
  });

  final String version;
  final int buildNumber;
  final String fileName;
  final String sha256;
  final int sizeBytes;
  final String notes;
  final String url;

  static MobileRelease? fromJson(Object? json) {
    if (json is! Map) return null;
    final Map<String, Object?> map = Map<String, Object?>.from(json);
    final Object? build = map['buildNumber'];
    final Object? size = map['sizeBytes'];
    if (build is! int || size is! int) return null;
    final Object? version = map['version'];
    final Object? fileName = map['fileName'];
    final Object? sha = map['sha256'];
    final Object? url = map['url'];
    if (version is! String ||
        fileName is! String ||
        sha is! String ||
        url is! String) {
      return null;
    }
    return MobileRelease(
      version: version,
      buildNumber: build,
      fileName: fileName,
      sha256: sha,
      sizeBytes: size,
      notes: map['notes'] is String ? map['notes']! as String : '',
      url: url,
    );
  }
}

class MobileConfig {
  const MobileConfig({
    this.apiVersion = 1,
    this.platformVersion = '',
    this.minAppBuild = 0,
    this.policy = const MobilePolicy(),
    this.release,
    this.branding,
    this.features = const <String>{},
    this.licenseState,
    this.licenseEdition,
    this.controlCapabilities = const <String>{},
    this.compatibleMode = false,
  });

  static const MobileConfig fallback = MobileConfig();

  final int apiVersion;
  final String platformVersion;
  final int minAppBuild;
  final MobilePolicy policy;
  final MobileRelease? release;
  final Map<String, Object?>? branding;
  final Set<String> features;

  /// `license.state` / `license.edition`, for About; null when absent.
  final String? licenseState;
  final String? licenseEdition;

  /// Control-ticket capabilities the platform can issue. Empty on platforms
  /// older than the list; the App then requests only the 2.0 set.
  final Set<String> controlCapabilities;
  final bool compatibleMode;

  factory MobileConfig.fromJson(Map<String, Object?> json) {
    final Map<String, Object?> body = unwrapConfig(json);
    final Object? policyJson = body['policy'];
    final Map<String, Object?> policy = policyJson is Map
        ? jsonMap(policyJson)
        : const <String, Object?>{};
    final Object? releases = body['releases'];
    Object? android;
    if (releases is Map) {
      android = jsonMap(releases)['android'];
    }
    final Object? minimum = body['minAppBuild'];
    final Object? api = body['apiVersion'];
    final int version = api is int ? api : 1;
    final Object? branding = body['branding'];
    final Object? license = body['license'];
    final Object? control = body['controlCapabilities'];
    return MobileConfig(
      apiVersion: version,
      platformVersion: body['platformVersion'] is String
          ? body['platformVersion']! as String
          : '',
      minAppBuild: minimum is int ? minimum : 0,
      policy: MobilePolicy(
        requireBiometric: policy['requireBiometric'] == true,
        idleLockMinutes: policy['idleLockMinutes'] is int
            ? policy['idleLockMinutes']! as int
            : null,
        blockScreenCapture: policy['blockScreenCapture'] == true,
        watermark: policy['watermark'] == true,
      ),
      release: MobileRelease.fromJson(android),
      branding: branding is Map ? jsonMap(branding) : null,
      features: licenseFeatures(body),
      licenseState: license is Map && license['state'] is String
          ? license['state'] as String
          : null,
      licenseEdition: license is Map && license['edition'] is String
          ? license['edition'] as String
          : null,
      controlCapabilities: control is List
          ? control.whereType<String>().toSet()
          : const <String>{},
      compatibleMode: version < 2,
    );
  }
}

/// A success envelope and a bare config object are both accepted.
Map<String, Object?> unwrapConfig(Map<String, Object?> root) {
  final Object? data = root['data'];
  if (data is! Map) return root;
  final Map<String, Object?> inner = jsonMap(data);
  if (inner.containsKey('apiVersion') ||
      inner.containsKey('license') ||
      inner.containsKey('branding') ||
      inner.containsKey('policy')) {
    return inner;
  }
  return root;
}

Set<String> licenseFeatures(Map<String, Object?> json) {
  final Object? license = json['license'];
  if (license is! Map) return const <String>{};
  final Object? raw = jsonMap(license)['features'];
  if (raw is! List) return const <String>{};
  return <String>{
    for (final Object? item in raw)
      if (item is String) item,
  };
}

bool isNewerBuild({required int local, required int remote}) => remote > local;

bool isBelowMinimum({required int local, required int minimum}) =>
    local < minimum;

Future<File> storeVerifiedApk({
  required Directory directory,
  required int buildNumber,
  required List<int> bytes,
  required String sha256,
  required int sizeBytes,
}) async {
  final File file = File('${directory.path}/update-$buildNumber.apk');
  await file.writeAsBytes(bytes, flush: true);
  if (sha256Hex(bytes) != sha256 || bytes.length != sizeBytes) {
    if (file.existsSync()) await file.delete();
    throw const UpdateChecksumMismatch();
  }
  return file;
}
