import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';

import 'package:redroid_mobile/core/http/platform_http.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';

/// Opens the TLS client for one origin: the stored profile's pinned anchor
/// when there is one, system roots otherwise.
typedef OriginClientFactory = Future<http.Client> Function(Uri origin);

/// The platform HTTP client. It binds to the server profile of each
/// request's origin and rebinds when the origin changes or a profile is
/// saved, so a server added after launch (fresh install, QR pairing,
/// switching servers) is trusted without restarting the App.
class ProfileHttpClient extends http.BaseClient {
  ProfileHttpClient({required this.open});

  factory ProfileHttpClient.fromStore(SecureStore store) {
    return ProfileHttpClient(
      open: (Uri origin) async {
        final ProfileRepository profiles = ProfileRepository(store);
        ServerProfile? match;
        for (final ServerProfile profile in await profiles.load()) {
          if (profile.origin.origin == origin.origin) match = profile;
        }
        final HttpClient io = match == null
            ? createPlatformHttpClient()
            : PlatformHttp.forProfile(
                match,
                anchorPem: await profiles.readAnchorBytes(match.id),
              );
        return IOClient(io);
      },
    );
  }

  final OriginClientFactory open;
  http.Client? _inner;
  String? _origin;
  int _revision = -1;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final Uri origin = Uri.parse(request.url.origin);
    final int revision = ProfileRepository.revision;
    http.Client? inner = _inner;
    if (inner == null || _origin != origin.origin || _revision != revision) {
      inner?.close();
      inner = await open(origin);
      _inner = inner;
      _origin = origin.origin;
      _revision = revision;
    }
    return inner.send(request);
  }

  @override
  void close() {
    _inner?.close();
    _inner = null;
  }
}
