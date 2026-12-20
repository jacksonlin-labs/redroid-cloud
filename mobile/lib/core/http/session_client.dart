import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';

import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/features/auth/renewal.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

class SessionLostException implements Exception {}

class SessionCredentials {
  SessionCredentials({required this.baseUrl});

  String baseUrl;
  String? apiToken;
  String? sessionToken;
  DateTime? sessionExpiresAt;
  String? userId;
  String? username;
  String? displayName;
  String? profileId;
  final List<String> trackedControlSessionIds = <String>[];

  /// Sessions this phone opened under an earlier platform web session (the
  /// App exchanges a new one on every start). Still this user on this phone,
  /// but they cannot issue tickets to the new web session, so resuming one
  /// means releasing it and opening a fresh one — without asking, since it
  /// is not "another terminal".
  final Set<String> inheritedControlSessionIds = <String>{};

  void clearSecrets() {
    apiToken = null;
    sessionToken = null;
    sessionExpiresAt = null;
    userId = null;
    username = null;
    displayName = null;
    trackedControlSessionIds.clear();
    inheritedControlSessionIds.clear();
  }
}

final Provider<http.Client> httpClientProvider = Provider<http.Client>((
  Ref ref,
) {
  throw StateError('Platform HTTP client is not configured');
});

final Provider<SessionCredentials> sessionCredentialsProvider =
    Provider<SessionCredentials>((Ref ref) {
      return SessionCredentials(baseUrl: defaultPlatformBaseUrl);
    });

class RenewalPhaseController extends Notifier<RenewalPhase> {
  @override
  RenewalPhase build() => RenewalPhase.idle;

  void update(RenewalPhase next) {
    if (state == next) return;
    state = next;
  }
}

final NotifierProvider<RenewalPhaseController, RenewalPhase>
renewalPhaseProvider = NotifierProvider<RenewalPhaseController, RenewalPhase>(
  RenewalPhaseController.new,
);

final Provider<SessionClient> sessionClientProvider = Provider<SessionClient>((
  Ref ref,
) {
  return SessionClient(
    httpClient: ref.watch(httpClientProvider),
    store: ref.watch(secureStoreProvider),
    credentials: ref.watch(sessionCredentialsProvider),
    now: DateTime.now,
    phase: () => ref.read(renewalPhaseProvider),
  );
});

class SessionClient {
  SessionClient({
    required this.httpClient,
    required this.store,
    required this.credentials,
    required this.now,
    required this.phase,
  });

  final http.Client httpClient;
  final SecureStore store;
  final SessionCredentials credentials;
  final DateTime Function() now;
  final RenewalPhase Function() phase;

  Future<void> restore() async {
    await _loadControlSessions();
    final bool renewed = await _exchange();
    if (!renewed) await _dropSession();
  }

  Future<http.Response> send({
    required String method,
    required String path,
    Map<String, Object?>? jsonBody,
    Map<String, String>? headers,
    bool authenticated = true,
    bool allowRenew = true,
  }) async {
    if (authenticated && allowRenew) await _renewIfDue();
    final http.Response response = await _raw(
      method: method,
      path: path,
      jsonBody: jsonBody,
      headers: headers,
      bearer: authenticated ? credentials.sessionToken : null,
    );
    if (response.statusCode != 401 || !authenticated || !allowRenew) {
      return response;
    }
    final bool renewed = await _exchange();
    if (!renewed) await _dropSession();
    return _raw(
      method: method,
      path: path,
      jsonBody: jsonBody,
      headers: headers,
      bearer: credentials.sessionToken,
    );
  }

  Future<http.Response> postMultipart({
    required String path,
    required String fileField,
    required String filename,
    required List<int> bytes,
    required MediaType contentType,
    required Map<String, String> fields,
  }) async {
    await _renewIfDue();
    try {
      final Uri url = Uri.parse(credentials.baseUrl).resolve(path);
      final http.MultipartRequest request = http.MultipartRequest('POST', url);
      request.headers['Accept-Language'] = L10n.active.acceptLanguage;
      request.headers['X-Request-ID'] = newRequestId();
      final String? bearer = credentials.sessionToken;
      if (bearer != null && bearer.isNotEmpty) {
        request.headers['Authorization'] = 'Bearer $bearer';
      }
      request.fields.addAll(fields);
      request.files.add(
        http.MultipartFile.fromBytes(
          fileField,
          bytes,
          filename: filename,
          contentType: contentType,
        ),
      );
      return await http.Response.fromStream(await httpClient.send(request));
    } on SocketException catch (error) {
      throw ApiCallException(messageForTransportError(L10n.active, error));
    } on TlsException catch (error) {
      throw ApiCallException(messageForTransportError(L10n.active, error));
    } on http.ClientException catch (error) {
      throw ApiCallException(messageForTransportError(L10n.active, error));
    }
  }

  Future<void> _renewIfDue() async {
    final DateTime? expiresAt = credentials.sessionExpiresAt;
    if (expiresAt == null) return;
    final DateTime current = now();
    if (expiresAt.difference(current) >= const Duration(minutes: 30)) return;
    if (!shouldRenewSession(
      phase: phase(),
      expiresAt: expiresAt,
      now: current,
    )) {
      return;
    }
    await _releaseTracked();
    final bool renewed = await _exchange();
    if (!renewed) await _dropSession();
  }

  Future<void> _releaseTracked() async {
    final List<String> ids = List<String>.of(
      credentials.trackedControlSessionIds,
    );
    for (final String id in ids) {
      final http.Response response = await _raw(
        method: 'DELETE',
        path: '/api/v1/control-sessions/$id',
        bearer: credentials.sessionToken,
      );
      if (response.statusCode == 401) return;
      if (response.statusCode >= 400) {
        throw exceptionForResponse(L10n.active, response);
      }
    }
  }

  Future<bool> _exchange() async {
    final String? apiToken = credentials.apiToken;
    if (apiToken == null || apiToken.isEmpty) return false;
    final http.Response response = await _raw(
      method: 'POST',
      path: '/api/v1/auth/api-token-session',
      bearer: apiToken,
    );
    if (response.statusCode == 401) return false;
    if (response.statusCode != 201 && response.statusCode != 200) {
      throw exceptionForResponse(L10n.active, response);
    }
    final Map<String, Object?> root = jsonMap(decodeJson(response.body));
    final Map<String, Object?> data = jsonMap(root['data']);
    final Map<String, Object?> profile = jsonMap(data['profile']);
    credentials.sessionToken = requiredString(data, 'sessionToken');
    credentials.sessionExpiresAt = DateTime.parse(
      requiredString(data, 'expiresAt'),
    );
    credentials.userId = requiredString(profile, 'id');
    credentials.username = requiredString(profile, 'username');
    credentials.displayName = _displayName(profile);
    // The new web session cannot use sessions the old one opened.
    credentials.inheritedControlSessionIds.addAll(
      credentials.trackedControlSessionIds,
    );
    credentials.trackedControlSessionIds.clear();
    await _saveControlSessions();
    return true;
  }

  Future<void> trackControlSession(String id) async {
    if (!credentials.trackedControlSessionIds.contains(id)) {
      credentials.trackedControlSessionIds.add(id);
    }
    await _saveControlSessions();
  }

  Future<void> untrackControlSession(String id) async {
    credentials.trackedControlSessionIds.remove(id);
    credentials.inheritedControlSessionIds.remove(id);
    await _saveControlSessions();
  }

  /// Drops inherited ids the platform no longer lists as held by this user.
  Future<void> keepInheritedControlSessions(Set<String> held) async {
    final int before = credentials.inheritedControlSessionIds.length;
    credentials.inheritedControlSessionIds.retainWhere(held.contains);
    if (credentials.inheritedControlSessionIds.length != before) {
      await _saveControlSessions();
    }
  }

  Future<void> _loadControlSessions() async {
    final String? profileId = credentials.profileId;
    if (profileId == null || profileId.isEmpty) return;
    final String? raw = await store.read(profileControlSessionsKey(profileId));
    if (raw == null || raw.isEmpty) return;
    try {
      final Object? ids = jsonDecode(raw);
      if (ids is List) {
        credentials.inheritedControlSessionIds.addAll(ids.whereType<String>());
      }
    } on FormatException {
      await store.delete(profileControlSessionsKey(profileId));
    }
  }

  Future<void> _saveControlSessions() async {
    final String? profileId = credentials.profileId;
    if (profileId == null || profileId.isEmpty) return;
    await store.write(
      profileControlSessionsKey(profileId),
      jsonEncode(
        <String>{
          ...credentials.trackedControlSessionIds,
          ...credentials.inheritedControlSessionIds,
        }.toList(),
      ),
    );
  }

  Future<http.Response> _raw({
    required String method,
    required String path,
    Map<String, Object?>? jsonBody,
    Map<String, String>? headers,
    String? bearer,
  }) async {
    try {
      final Uri url = Uri.parse(credentials.baseUrl).resolve(path);
      final http.Request request = http.Request(method, url);
      request.headers['Accept-Language'] = L10n.active.acceptLanguage;
      request.headers['X-Request-ID'] = newRequestId();
      if (headers != null) {
        request.headers.addAll(headers);
      }
      if (bearer != null && bearer.isNotEmpty) {
        request.headers['Authorization'] = 'Bearer $bearer';
      }
      if (jsonBody != null) {
        request.headers['Content-Type'] = 'application/json';
        request.body = _encode(jsonBody);
      }
      return await http.Response.fromStream(await httpClient.send(request));
    } on SocketException catch (error) {
      throw ApiCallException(messageForTransportError(L10n.active, error));
    } on TlsException catch (error) {
      throw ApiCallException(messageForTransportError(L10n.active, error));
    } on http.ClientException catch (error) {
      throw ApiCallException(messageForTransportError(L10n.active, error));
    }
  }

  Future<Never> _dropSession() async {
    final String? profileId = credentials.profileId;
    credentials.clearSecrets();
    credentials.profileId = null;
    if (profileId != null && profileId.isNotEmpty) {
      await store.delete(profileTokenKey(profileId));
    }
    throw SessionLostException();
  }
}

String _displayName(Map<String, Object?> profile) {
  final Object? nickname = profile['nickname'];
  if (nickname is String && nickname.trim().isNotEmpty) return nickname.trim();
  final Object? displayName = profile['displayName'];
  if (displayName is String && displayName.trim().isNotEmpty) {
    return displayName.trim();
  }
  return requiredString(profile, 'username');
}

String _encode(Map<String, Object?> jsonBody) {
  return jsonEncodeObject(jsonBody);
}

String newRequestId() {
  final Random random = Random.secure();
  final List<int> bytes = List<int>.generate(
    16,
    (int index) => random.nextInt(256),
    growable: false,
  );
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  final String raw = bytes
      .map((int value) => value.toRadixString(16).padLeft(2, '0'))
      .join();
  return '${raw.substring(0, 8)}-${raw.substring(8, 12)}-${raw.substring(12, 16)}-${raw.substring(16, 20)}-${raw.substring(20)}';
}

String jsonEncodeObject(Map<String, Object?> value) {
  return _JsonEncoder.encode(value);
}

abstract final class _JsonEncoder {
  static String encode(Object? value) {
    if (value == null) return 'null';
    if (value is String) return '"${_escape(value)}"';
    if (value is bool || value is num) return value.toString();
    if (value is Map<String, Object?>) {
      final String body = value.entries
          .map(
            (MapEntry<String, Object?> entry) =>
                '"${_escape(entry.key)}":${encode(entry.value)}',
          )
          .join(',');
      return '{$body}';
    }
    if (value is List<Object?>) {
      return '[${value.map(encode).join(',')}]';
    }
    throw FormatException('unsupported json value');
  }

  static String _escape(String value) {
    return value
        .replaceAll('\\', r'\\')
        .replaceAll('"', r'\"')
        .replaceAll('\n', r'\n')
        .replaceAll('\r', r'\r');
  }
}
