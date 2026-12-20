import 'dart:convert';
import 'dart:typed_data';

import 'package:archive/archive.dart';

import 'package:redroid_mobile/core/diagnostics/log_ring.dart';

const int diagnosticsMaxBytes = 5 * 1024 * 1024;

Uint8List buildDiagnosticsZip({
  required LogRing ring,
  required Map<String, Object?> device,
  required Map<String, Object?> lastSession,
  Map<String, String> extraLogs = const <String, String>{},
}) {
  _rejectSecretFields(device);
  _rejectSecretFields(lastSession);
  final Archive archive = Archive();
  void add(String name, String body) {
    final List<int> bytes = utf8.encode(body);
    archive.addFile(ArchiveFile(name, bytes.length, bytes));
  }

  add('app.log', ring.lines.join('\n'));
  for (final MapEntry<String, String> extra in extraLogs.entries) {
    add(extra.key, extra.value);
  }
  add('device.json', jsonEncode(device));
  add('last_session.json', jsonEncode(lastSession));
  final List<int> encoded = ZipEncoder().encode(archive);
  if (encoded.length > diagnosticsMaxBytes) {
    throw StateError('diagnostics too large');
  }
  return Uint8List.fromList(encoded);
}

void _rejectSecretFields(Map<String, Object?> json) {
  for (final MapEntry<String, Object?> entry in json.entries) {
    final String key = entry.key.toLowerCase();
    if (key.contains('token') ||
        key.contains('password') ||
        key == 'code' ||
        key.contains('clipboard')) {
      throw StateError('diagnostics field ${entry.key}');
    }
    final Object? value = entry.value;
    if (value is Map<String, Object?>) _rejectSecretFields(value);
  }
}
