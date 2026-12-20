import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/app.dart';
import 'package:redroid_mobile/core/tls/fingerprint.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';

void main() {
  test('a newer build is offered and an older build is not', () {
    expect(isNewerBuild(local: 100, remote: 101), isTrue);
    expect(isNewerBuild(local: 101, remote: 101), isFalse);
    expect(isNewerBuild(local: 102, remote: 101), isFalse);
  });

  test('a build below the minimum is blocked', () {
    expect(
      authRedirect(
        loading: false,
        loggedIn: true,
        location: '/devices',
        updateRequired: true,
      ),
      '/force-update',
    );
    expect(
      authRedirect(
        loading: false,
        loggedIn: false,
        location: '/login',
        updateRequired: true,
      ),
      '/force-update',
    );
    expect(
      authRedirect(
        loading: false,
        loggedIn: true,
        location: '/force-update',
        updateRequired: true,
      ),
      isNull,
    );
    expect(isBelowMinimum(local: 100, minimum: 101), isTrue);
    expect(isBelowMinimum(local: 101, minimum: 101), isFalse);
  });

  test('a bad checksum deletes the file', () async {
    final Directory dir = Directory.systemTemp.createTempSync('rc-update');
    addTearDown(() => dir.deleteSync(recursive: true));
    const List<int> bytes = <int>[1, 2, 3, 4];
    await expectLater(
      storeVerifiedApk(
        directory: dir,
        buildNumber: 2,
        bytes: bytes,
        sha256: '0' * 64,
        sizeBytes: bytes.length,
      ),
      throwsA(isA<UpdateChecksumMismatch>()),
    );
    expect(File('${dir.path}/update-2.apk').existsSync(), isFalse);

    final File kept = await storeVerifiedApk(
      directory: dir,
      buildNumber: 3,
      bytes: bytes,
      sha256: sha256Hex(bytes),
      sizeBytes: bytes.length,
    );
    expect(kept.existsSync(), isTrue);
  });
}
