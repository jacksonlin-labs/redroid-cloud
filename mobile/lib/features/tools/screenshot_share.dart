import 'dart:typed_data';

Future<Uint8List?> shareCapturedFrame({
  required Future<Uint8List?> Function() capture,
  required Future<void> Function(Uint8List bytes) share,
}) async {
  final Uint8List? bytes = await capture();
  if (bytes == null || bytes.isEmpty) return null;
  await share(bytes);
  return bytes;
}

/// What the user typed as a link: a bare host ("example.com") means https.
String normalizeLink(String value) {
  final String trimmed = value.trim();
  if (trimmed.isEmpty || trimmed.contains('://')) return trimmed;
  return 'https://$trimmed';
}

bool isOpenableUrl(String value) {
  final Uri? uri = Uri.tryParse(value.trim());
  if (uri == null || !uri.hasScheme) return false;
  final String scheme = uri.scheme.toLowerCase();
  return (scheme == 'https' || scheme == 'http') && uri.host.isNotEmpty;
}
