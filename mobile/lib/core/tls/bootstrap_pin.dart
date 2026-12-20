import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/platform_http.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/core/tls/fingerprint.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

const String _probeSha256 =
    '0000000000000000000000000000000000000000000000000000000000000000';

class TrustFingerprintMismatch extends ApiCallException {
  TrustFingerprintMismatch(super.message) : super(code: codeValue);

  static const String codeValue = 'TRUST_FINGERPRINT_MISMATCH';
}

class BootstrapFailed implements Exception {
  const BootstrapFailed();
}

class MobileTrust {
  const MobileTrust({
    required this.anchorPem,
    required this.anchorSha256,
    required this.serverSha256,
  });

  final String? anchorPem;
  final String? anchorSha256;
  final String serverSha256;
}

Future<ServerProfile> bootstrapTrust({
  required Uri origin,
  required String? anchorSha256,
  required String serverSha256,
  required SecureStore store,
  required String displayName,
  DateTime Function()? now,
  String Function()? newId,
  bool acceptReportedAnchor = false,
}) async {
  final Uri checked = requireHttpsBase(origin.toString());
  if (anchorSha256 != null && !fingerprintPattern.hasMatch(anchorSha256)) {
    throw const FormatException('anchorSha256');
  }
  if (!fingerprintPattern.hasMatch(serverSha256)) {
    throw const FormatException('serverSha256');
  }
  final bool pin = anchorSha256 != null || acceptReportedAnchor;
  final HttpClient bootstrap = HttpClient();
  bootstrap.connectionTimeout = const Duration(seconds: 10);
  if (pin) {
    bootstrap.badCertificateCallback =
        (X509Certificate certificate, String host, int port) {
          return bootstrapPinMatches(
            host: host,
            port: port,
            certificateDer: certificate.der,
            origin: checked,
            serverSha256: serverSha256,
          );
        };
  }
  final MobileTrust trust;
  try {
    trust = await _readTrust(bootstrap, checked);
  } finally {
    bootstrap.close(force: true);
  }
  final String? resolvedAnchor;
  final String? resolvedPem;
  if (acceptReportedAnchor) {
    if (trust.anchorPem == null) {
      resolvedAnchor = null;
      resolvedPem = null;
    } else {
      final String? actual = anchorSha256FromPem(trust.anchorPem!);
      if (actual == null || actual != trust.anchorSha256) {
        throw TrustFingerprintMismatch(L10n.active.trustFingerprintMismatch);
      }
      resolvedAnchor = actual;
      resolvedPem = trust.anchorPem;
    }
  } else if (pin) {
    final String? pem = trust.anchorPem;
    final String? actual = pem == null ? null : anchorSha256FromPem(pem);
    if (actual != anchorSha256) {
      throw TrustFingerprintMismatch(L10n.active.trustFingerprintMismatch);
    }
    resolvedAnchor = anchorSha256;
    resolvedPem = pem;
  } else {
    resolvedAnchor = null;
    resolvedPem = null;
  }
  final ServerProfile draft = ServerProfile(
    id: 'draft',
    origin: checked,
    displayName: displayName,
    anchorSha256: resolvedAnchor,
    addedAt: DateTime.utc(2026),
  );
  final Uint8List? pemBytes = resolvedPem == null
      ? null
      : Uint8List.fromList(utf8.encode(resolvedPem));
  final HttpClient confirmed = resolvedAnchor == null
      ? createPlatformHttpClient()
      : PlatformHttp.forProfile(draft, anchorPem: pemBytes);
  confirmed.connectionTimeout = const Duration(seconds: 10);
  try {
    final HttpClientRequest request = await confirmed.getUrl(
      checked.resolve('/api/v1/mobile/config'),
    );
    final HttpClientResponse response = await request.close();
    if (response.statusCode != 200) {
      await response.drain<void>();
      throw const BootstrapFailed();
    }
    await response.drain<void>();
  } finally {
    confirmed.close(force: true);
  }
  return _saveProfile(
    store: store,
    origin: checked,
    displayName: displayName,
    anchorSha256: resolvedAnchor,
    anchorPem: resolvedPem,
    now: now,
    newId: newId,
  );
}

Future<String> probeServerSha256(Uri origin) async {
  final Uri checked = requireHttpsBase(origin.toString());
  final HttpClient client = HttpClient();
  client.connectionTimeout = const Duration(seconds: 10);
  final List<X509Certificate> observed = <X509Certificate>[];
  client.badCertificateCallback =
      (X509Certificate certificate, String host, int port) {
        observed.add(certificate);
        return bootstrapPinMatches(
          host: host,
          port: port,
          certificateDer: certificate.der,
          origin: checked,
          serverSha256: _probeSha256,
        );
      };
  try {
    final HttpClientRequest request = await client.getUrl(
      checked.resolve('/api/v1/mobile/trust'),
    );
    final HttpClientResponse response = await request.close();
    final X509Certificate? trusted = response.certificate;
    await response.drain<void>();
    if (trusted != null) return sha256Hex(trusted.der);
  } on HandshakeException {
    // The probe pin does not match, so the handshake stops after capture.
  } finally {
    client.close(force: true);
  }
  if (observed.isEmpty) throw const BootstrapFailed();
  return sha256Hex(observed.last.der);
}

Future<MobileTrust> _readTrust(HttpClient client, Uri origin) async {
  final HttpClientRequest request = await client.getUrl(
    origin.resolve('/api/v1/mobile/trust'),
  );
  final HttpClientResponse response = await request.close();
  final String body = await utf8.decodeStream(response);
  if (response.statusCode != 200) throw const BootstrapFailed();
  // Every platform route answers `{ "data": … }` (03 §3.1).
  final Map<String, Object?> json = jsonMap(jsonMap(decodeJson(body))['data']);
  final String? anchorPem = optionalString(json, 'anchorPem');
  final String? anchorSha256 = optionalString(json, 'anchorSha256');
  if (anchorSha256 != null && !fingerprintPattern.hasMatch(anchorSha256)) {
    throw const FormatException('anchorSha256');
  }
  final Object? server = json['serverSha256'];
  if (server is! String || !fingerprintPattern.hasMatch(server)) {
    throw const FormatException('serverSha256');
  }
  return MobileTrust(
    anchorPem: anchorPem,
    anchorSha256: anchorSha256,
    serverSha256: server,
  );
}

Future<ServerProfile> _saveProfile({
  required SecureStore store,
  required Uri origin,
  required String displayName,
  required String? anchorSha256,
  required String? anchorPem,
  required DateTime Function()? now,
  required String Function()? newId,
}) async {
  final ProfileRepository repository = ProfileRepository(store);
  final List<ServerProfile> existing = await repository.load();
  ServerProfile? match;
  for (final ServerProfile profile in existing) {
    if (profile.origin.toString() == origin.toString()) match = profile;
  }
  if (match == null && existing.length >= maxServerProfiles) {
    throw StateError('server profile limit');
  }
  final ServerProfile profile = ServerProfile(
    id: match?.id ?? (newId ?? newServerProfileId)(),
    origin: origin,
    displayName: displayName,
    anchorSha256: anchorSha256,
    addedAt: match?.addedAt ?? (now ?? DateTime.now)().toUtc(),
  );
  final List<ServerProfile> next = match == null
      ? <ServerProfile>[...existing, profile]
      : <ServerProfile>[
          for (final ServerProfile item in existing)
            if (item.id == profile.id) profile else item,
        ];
  await repository.save(next);
  if (anchorPem != null) await repository.writeAnchor(profile.id, anchorPem);
  await repository.setActive(profile.id);
  return profile;
}
