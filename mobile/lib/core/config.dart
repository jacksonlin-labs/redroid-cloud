/// Prefilled on the sign-in page. A build for one known deployment passes
/// `--dart-define=RC_DEFAULT_SERVER=https://<host>` (tool/build-apk.sh reads it
/// from the environment); the public build keeps the placeholder, and users
/// connect by scanning the pairing QR code or typing their server address.
const String defaultPlatformBaseUrl = String.fromEnvironment(
  'RC_DEFAULT_SERVER',
  defaultValue: 'https://redroid.example.com',
);
const String platformBaseUrlKey = 'mobile.platformBaseUrl';
const String apiTokenStorageKey = 'mobile.apiToken';

/// Accepts an https origin. A trailing slash is removed; any other path,
/// query, fragment, or user info is rejected.
Uri requireHttpsBase(String raw) {
  final Uri uri = Uri.parse(raw.trim());
  final bool pathAllowed = uri.path.isEmpty || uri.path == '/';
  if (uri.scheme != 'https' ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.hasQuery ||
      uri.hasFragment ||
      !pathAllowed) {
    throw const FormatException('platform address must be an https origin');
  }
  return Uri(
    scheme: 'https',
    host: uri.host,
    port: uri.hasPort ? uri.port : null,
  );
}
