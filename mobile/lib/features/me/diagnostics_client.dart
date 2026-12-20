import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http_parser/http_parser.dart';

import 'package:redroid_mobile/core/diagnostics/diagnostics_bundle.dart';
import 'package:redroid_mobile/core/diagnostics/log_ring.dart';
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

class DiagnosticsUpload {
  const DiagnosticsUpload({required this.id, required this.sizeBytes});

  final String id;
  final int sizeBytes;
}

class DiagnosticsClient {
  DiagnosticsClient({required this.client});

  final SessionClient client;

  Future<DiagnosticsUpload> upload({
    required LogRing ring,
    required Map<String, Object?> device,
    required Map<String, Object?> lastSession,
    required String note,
    required String platform,
    required String appVersion,
    Map<String, String> extraLogs = const <String, String>{},
  }) async {
    final String trimmed = note.trim();
    if (trimmed.length > 500) {
      throw const FormatException('note');
    }
    if (platform != 'android' && platform != 'ios') {
      throw const FormatException('platform');
    }
    final List<int> zip = buildDiagnosticsZip(
      ring: ring,
      device: device,
      lastSession: lastSession,
      extraLogs: extraLogs,
    );
    final response = await client.postMultipart(
      path: '/api/v1/mobile/diagnostics',
      fileField: 'bundle',
      filename: 'diagnostics.zip',
      bytes: zip,
      contentType: MediaType('application', 'zip'),
      fields: <String, String>{
        'note': trimmed,
        'platform': platform,
        'appVersion': appVersion,
      },
    );
    if (response.statusCode != 200 && response.statusCode != 201) {
      throw exceptionForResponse(L10n.active, response);
    }
    final Map<String, Object?> body = jsonMap(decodeJson(response.body));
    return DiagnosticsUpload(
      id: requiredString(body, 'id'),
      sizeBytes: body['sizeBytes'] is int ? body['sizeBytes']! as int : 0,
    );
  }
}

final Provider<DiagnosticsClient> diagnosticsClientProvider =
    Provider<DiagnosticsClient>((Ref ref) {
      return DiagnosticsClient(client: ref.watch(sessionClientProvider));
    });

String diagnosticsPlatform() => Platform.isIOS ? 'ios' : 'android';
