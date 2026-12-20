import 'dart:math';

import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/tls/fingerprint.dart';

const int maxServerProfiles = 5;
const String defaultProfileName = 'Redroid Cloud';

final class ServerProfile {
  const ServerProfile({
    required this.id,
    required this.origin,
    required this.displayName,
    required this.anchorSha256,
    required this.addedAt,
  });

  final String id;
  final Uri origin;
  final String displayName;
  final String? anchorSha256;
  final DateTime addedAt;

  Map<String, Object?> toJson() {
    return <String, Object?>{
      'id': id,
      'origin': origin.toString(),
      'displayName': displayName,
      'anchorSha256': anchorSha256,
      'addedAt': addedAt.toUtc().toIso8601String(),
    };
  }

  static ServerProfile fromJson(Map<String, Object?> json) {
    final String id = _text(json, 'id');
    if (id.contains('.') || id.contains('/')) {
      throw const FormatException('profile id');
    }
    final String displayName = _text(json, 'displayName');
    final Object? anchor = json['anchorSha256'];
    String? anchorSha256;
    if (anchor != null) {
      if (anchor is! String || !fingerprintPattern.hasMatch(anchor)) {
        throw const FormatException('anchorSha256');
      }
      anchorSha256 = anchor;
    }
    final Object? added = json['addedAt'];
    if (added is! String) throw const FormatException('addedAt');
    return ServerProfile(
      id: id,
      origin: requireHttpsBase(_text(json, 'origin')),
      displayName: displayName,
      anchorSha256: anchorSha256,
      addedAt: DateTime.parse(added).toUtc(),
    );
  }
}

String newServerProfileId() {
  final Random random = Random.secure();
  final List<int> bytes = List<int>.generate(
    16,
    (int index) => random.nextInt(256),
    growable: false,
  );
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  final String raw = bytes
      .map((int value) => value.toRadixString(16).padLeft(2, '0'))
      .join();
  return '${raw.substring(0, 8)}-${raw.substring(8, 12)}-${raw.substring(12, 16)}-${raw.substring(16, 20)}-${raw.substring(20)}';
}

String _text(Map<String, Object?> json, String key) {
  final Object? value = json[key];
  if (value is! String || value.isEmpty) {
    throw FormatException(key);
  }
  return value;
}
