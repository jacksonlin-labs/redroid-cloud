import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/tls/fingerprint.dart';

final RegExp _pairingCode = RegExp(r'^[A-Za-z0-9_-]{43}$');

sealed class PairParse {}

final class PairUri extends PairParse {
  PairUri({
    required this.origin,
    required this.serverSha256,
    required this.anchorSha256,
    required this.code,
    required this.productName,
  });

  final Uri origin;
  final String serverSha256;
  final String? anchorSha256;
  final String code;
  final String productName;
}

sealed class PairUriError extends PairParse {}

final class PairUriUnsupportedVersion extends PairUriError {}

final class PairUriMalformed extends PairUriError {
  PairUriMalformed(this.field);

  final String field;
}

PairParse parsePairUri(String raw) {
  final Uri uri = Uri.tryParse(raw) ?? Uri();
  if (uri.scheme != 'rcloud' || uri.host != 'pair') {
    return PairUriMalformed('scheme');
  }
  final Map<String, String> query = uri.queryParameters;
  final String? version = query['v'];
  if (version == null || version.isEmpty) return PairUriMalformed('v');
  if (version != '1') return PairUriUnsupportedVersion();
  final String? originRaw = query['o'];
  if (originRaw == null || originRaw.isEmpty) return PairUriMalformed('o');
  final Uri origin;
  try {
    origin = requireHttpsBase(originRaw);
  } on FormatException {
    return PairUriMalformed('o');
  }
  final String? serverSha256 = query['s'];
  if (serverSha256 == null || !fingerprintPattern.hasMatch(serverSha256)) {
    return PairUriMalformed('s');
  }
  final String? anchorRaw = query['a'];
  String? anchorSha256;
  if (anchorRaw != null && anchorRaw.isNotEmpty) {
    if (!fingerprintPattern.hasMatch(anchorRaw)) return PairUriMalformed('a');
    anchorSha256 = anchorRaw;
  }
  final String? code = query['c'];
  if (code == null || !_pairingCode.hasMatch(code)) {
    return PairUriMalformed('c');
  }
  final String? productName = query['n'];
  if (productName == null || productName.isEmpty) return PairUriMalformed('n');
  return PairUri(
    origin: origin,
    serverSha256: serverSha256,
    anchorSha256: anchorSha256,
    code: code,
    productName: productName,
  );
}

String? locationForPairLink(Uri uri) {
  final bool native = uri.scheme == 'rcloud' && uri.host == 'pair';
  if (!native && uri.path != '/pair') return null;
  final String raw = native ? uri.toString() : 'rcloud://pair?${uri.query}';
  final PairParse parsed = parsePairUri(raw);
  if (parsed is PairUri) return '/connect-server';
  return '/welcome';
}
