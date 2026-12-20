import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';

final RegExp fingerprintPattern = RegExp(r'^[0-9a-f]{64}$');

String sha256Hex(List<int> bytes) {
  return sha256.convert(bytes).toString();
}

String formatFingerprint(String hex) {
  if (!fingerprintPattern.hasMatch(hex)) {
    throw const FormatException('fingerprint must be 64 lowercase hex chars');
  }
  final StringBuffer buffer = StringBuffer();
  for (int index = 0; index < hex.length; index += 4) {
    if (index > 0) buffer.write(' ');
    buffer.write(hex.substring(index, index + 4));
  }
  return buffer.toString();
}

Uint8List? derFromCertificatePem(String pem) {
  final RegExp block = RegExp(
    r'-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----',
  );
  final RegExpMatch? match = block.firstMatch(pem);
  if (match == null) return null;
  final String body = match.group(1)!.replaceAll(RegExp(r'\s'), '');
  try {
    return Uint8List.fromList(base64Decode(body));
  } on FormatException {
    return null;
  }
}

String? anchorSha256FromPem(String pem) {
  final Uint8List? der = derFromCertificatePem(pem);
  if (der == null) return null;
  return sha256Hex(der);
}

bool bootstrapPinMatches({
  required String host,
  required int port,
  required List<int> certificateDer,
  required Uri origin,
  required String serverSha256,
}) {
  final int expectedPort = origin.hasPort ? origin.port : 443;
  return host == origin.host &&
      port == expectedPort &&
      sha256Hex(certificateDer) == serverSha256;
}
