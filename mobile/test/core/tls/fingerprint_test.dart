import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/core/tls/fingerprint.dart';

void main() {
  test('sha256 hex matches the known abc vector', () {
    expect(
      sha256Hex(utf8.encode('abc')),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  test('a fingerprint is shown as 16 groups of 4', () {
    const String hex =
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    final String grouped = formatFingerprint(hex);
    expect(grouped.split(' '), hasLength(16));
    expect(grouped.replaceAll(' ', ''), hex);
    expect(() => formatFingerprint('ABC'), throwsFormatException);
  });

  test('pin comparison requires host, port, and certificate hash', () {
    final Uri origin = Uri.parse('https://127.0.0.1:8443');
    const List<int> der = <int>[1, 2, 3];
    final String hash = sha256Hex(der);
    expect(
      bootstrapPinMatches(
        host: '127.0.0.1',
        port: 8443,
        certificateDer: der,
        origin: origin,
        serverSha256: hash,
      ),
      isTrue,
    );
    expect(
      bootstrapPinMatches(
        host: 'evil.example',
        port: 8443,
        certificateDer: der,
        origin: origin,
        serverSha256: hash,
      ),
      isFalse,
    );
    expect(
      bootstrapPinMatches(
        host: '127.0.0.1',
        port: 443,
        certificateDer: der,
        origin: origin,
        serverSha256: hash,
      ),
      isFalse,
    );
    expect(
      bootstrapPinMatches(
        host: '127.0.0.1',
        port: 8443,
        certificateDer: der,
        origin: origin,
        serverSha256: '0' * 64,
      ),
      isFalse,
    );
    expect(
      bootstrapPinMatches(
        host: 'example.com',
        port: 443,
        certificateDer: der,
        origin: Uri.parse('https://example.com'),
        serverSha256: hash,
      ),
      isTrue,
    );
  });
}
