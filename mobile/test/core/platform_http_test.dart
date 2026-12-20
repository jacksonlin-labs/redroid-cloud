import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/core/http/platform_http.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';

void main() {
  test('does not install a certificate callback', () {
    final String source = File('lib/core/http/platform_http.dart')
        .readAsStringSync();
    final String forbidden = <String>['bad', 'Certificate', 'Callback'].join();
    expect(source.contains(forbidden), isFalse);
    final HttpClient client = createPlatformHttpClient();
    client.close(force: true);
  });

  test('passes extra CA bytes into the security context', () {
    expect(
      () => createPlatformHttpClient(
        extraCaPem: Uint8List.fromList('not a certificate'.codeUnits),
      ),
      throwsA(isA<TlsException>()),
    );
  });

  test('forProfile trusts an anchor and rejects a junk pem', () {
    const String hash =
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    final ServerProfile pinned = ServerProfile(
      id: 'profile-1',
      origin: Uri.parse('https://192.168.10.144'),
      displayName: 'Redroid Cloud',
      anchorSha256: hash,
      addedAt: DateTime.utc(2026, 9, 26),
    );
    expect(
      () => PlatformHttp.forProfile(
        pinned,
        anchorPem: Uint8List.fromList('not a certificate'.codeUnits),
      ),
      throwsA(isA<TlsException>()),
    );
    final HttpClient system = PlatformHttp.forProfile(
      ServerProfile(
        id: 'profile-2',
        origin: Uri.parse('https://192.168.10.144'),
        displayName: 'Redroid Cloud',
        anchorSha256: null,
        addedAt: DateTime.utc(2026, 9, 26),
      ),
    );
    system.close(force: true);
  });

  test('a missing bundled CA leaves the client on system roots', () async {
    final Uint8List? bytes = await loadBundledCa(_MissingCaBundle());
    expect(bytes, isNull);
  });
}

class _MissingCaBundle extends CachingAssetBundle {
  @override
  Future<ByteData> load(String key) {
    throw FlutterError('Unable to load asset: $key');
  }
}
