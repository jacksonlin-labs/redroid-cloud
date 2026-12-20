class MobileDevice {
  const MobileDevice({
    required this.tokenId,
    required this.deviceName,
    required this.platform,
    required this.createdAt,
    required this.lastUsedAt,
    required this.expiresAt,
    required this.current,
  });

  final String tokenId;
  final String deviceName;
  final String platform;
  final String createdAt;
  final String? lastUsedAt;
  final String expiresAt;
  final bool current;

  factory MobileDevice.fromJson(Map<String, Object?> json) {
    final Object? lastUsed = json['lastUsedAt'];
    return MobileDevice(
      tokenId: _string(json, 'tokenId'),
      deviceName: _string(json, 'deviceName'),
      platform: _string(json, 'platform'),
      createdAt: _string(json, 'createdAt'),
      lastUsedAt: lastUsed is String ? lastUsed : null,
      expiresAt: _string(json, 'expiresAt'),
      current: json['current'] == true,
    );
  }
}

String _string(Map<String, Object?> json, String key) {
  final Object? value = json[key];
  if (value is! String || value.isEmpty) {
    throw FormatException('missing $key');
  }
  return value;
}
