import 'dart:convert';
import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/tls/bootstrap_pin.dart';
import 'package:redroid_mobile/core/tls/fingerprint.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

import 'live_cert.dart';

void main() {
  test('a matching fingerprint bootstraps and a mismatch stops', () async {
    final IssuedCertificate certificate = await issueLoopbackCertificate();
    addTearDown(certificate.delete);
    final String fingerprint = anchorSha256FromPem(certificate.certificatePem)!;
    final HttpServer server = await HttpServer.bindSecure(
      InternetAddress.loopbackIPv4,
      0,
      certificate.serverContext(),
    );
    addTearDown(server.close);
    final List<String> paths = <String>[];
    server.listen((HttpRequest request) async {
      paths.add(request.uri.path);
      request.response.headers.contentType = ContentType.json;
      if (request.uri.path == '/api/v1/mobile/trust') {
        request.response.write(
          jsonEncode(<String, Object?>{
            'data': <String, Object?>{
              'anchorPem': certificate.certificatePem,
              'anchorSha256': fingerprint,
              'serverSha256': fingerprint,
            },
          }),
        );
      } else if (request.uri.path == '/api/v1/mobile/config') {
        request.response.write('{"apiVersion":2}');
      } else {
        request.response.statusCode = 404;
      }
      await request.response.close();
    });
    final Uri origin = Uri.parse('https://127.0.0.1:${server.port}');
    final _MemoryStore store = _MemoryStore();

    await withLiveHttp(() async {
      final profile = await bootstrapTrust(
        origin: origin,
        anchorSha256: fingerprint,
        serverSha256: fingerprint,
        store: store,
        displayName: 'Lab',
        newId: () => 'profile-lab',
        now: () => DateTime.utc(2026, 9, 26),
      );
      expect(profile.id, 'profile-lab');
      expect(profile.anchorSha256, fingerprint);
      expect(profile.displayName, 'Lab');
      expect(paths, <String>['/api/v1/mobile/trust', '/api/v1/mobile/config']);
      expect(
        await ProfileRepository(store).readAnchor(profile.id),
        contains('BEGIN CERTIFICATE'),
      );

      final _MemoryStore mismatch = _MemoryStore();
      await expectLater(
        bootstrapTrust(
          origin: origin,
          anchorSha256: '0' * 64,
          serverSha256: fingerprint,
          store: mismatch,
          displayName: 'Lab',
        ),
        throwsA(
          isA<TrustFingerprintMismatch>()
              .having(
                (TrustFingerprintMismatch error) => error.code,
                'code',
                'TRUST_FINGERPRINT_MISMATCH',
              )
              .having(
                (TrustFingerprintMismatch error) => error.message,
                'message',
                lookupAppLocalizations(const Locale('zh'))
                    .trustFingerprintMismatch,
              ),
        ),
      );
      expect(await ProfileRepository(mismatch).load(), isEmpty);

      final HttpClient rejected = HttpClient();
      rejected.badCertificateCallback =
          (X509Certificate cert, String host, int port) {
            return bootstrapPinMatches(
              host: host,
              port: port,
              certificateDer: cert.der,
              origin: Uri.parse('https://evil.example'),
              serverSha256: fingerprint,
            );
          };
      await expectLater(() async {
        final HttpClientRequest request = await rejected.getUrl(
          origin.resolve('/api/v1/mobile/trust'),
        );
        await request.close();
      }, throwsA(isA<HandshakeException>()));
      rejected.close(force: true);

      expect(await probeServerSha256(origin), fingerprint);
    });
  });

  test('config failure does not save the profile', () async {
    final IssuedCertificate certificate = await issueLoopbackCertificate();
    addTearDown(certificate.delete);
    final String fingerprint = anchorSha256FromPem(certificate.certificatePem)!;
    final HttpServer server = await HttpServer.bindSecure(
      InternetAddress.loopbackIPv4,
      0,
      certificate.serverContext(),
    );
    addTearDown(server.close);
    server.listen((HttpRequest request) async {
      if (request.uri.path == '/api/v1/mobile/config') {
        request.response.statusCode = 500;
      } else {
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode(<String, Object?>{
            'data': <String, Object?>{
              'anchorPem': certificate.certificatePem,
              'anchorSha256': fingerprint,
              'serverSha256': fingerprint,
            },
          }),
        );
      }
      await request.response.close();
    });
    final _MemoryStore store = _MemoryStore();
    await withLiveHttp(() async {
      await expectLater(
        bootstrapTrust(
          origin: Uri.parse('https://127.0.0.1:${server.port}'),
          anchorSha256: fingerprint,
          serverSha256: fingerprint,
          store: store,
          displayName: 'Lab',
        ),
        throwsA(isA<BootstrapFailed>()),
      );
    });
    expect(await ProfileRepository(store).load(), isEmpty);
  });
}

class _MemoryStore implements SecureStore {
  final Map<String, String> values = <String, String>{};

  @override
  Future<void> delete(String key) async {
    values.remove(key);
  }

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async {
    values[key] = value;
  }
}
