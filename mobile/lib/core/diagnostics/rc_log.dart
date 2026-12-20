import 'dart:async';
import 'dart:convert';
import 'dart:developer' as developer;
import 'dart:io';

import 'package:flutter/foundation.dart';

import 'package:redroid_mobile/core/diagnostics/log_ring.dart';

final RegExp _secret = RegExp(
  r'(Bearer\s+|token[=:\s]+|code[=:\s]+|clipboard[=:\s]+|TEXT\s+)(.+)$',
  caseSensitive: false,
);

final RegExp _pairingCode = RegExp(
  r'(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])',
);

String redactSecrets(String line) {
  final String coded = line.replaceAllMapped(_pairingCode, (Match match) {
    final String value = match.group(0)!;
    return '<redacted len=${value.length}>';
  });
  return coded.replaceAllMapped(_secret, (Match match) {
    final String value = match.group(2)!;
    if (value.startsWith('<redacted')) return match.group(0)!;
    return '${match.group(1)}<redacted len=${value.length}>';
  });
}

abstract final class RcLog {
  static LogRing ring = LogRing();
  static FileLog? files;

  static void write(String message) {
    final String clean = redactSecrets(message);
    ring.add(clean);
    final FileLog? sink = files;
    if (sink != null) unawaited(sink.append(clean));
    developer.log(clean, name: 'redroid');
  }
}

class FileLog {
  FileLog(this.directory, {this.maxBytes = 1024 * 1024});

  final Directory directory;
  final int maxBytes;

  Future<void> append(String line) async {
    final File current = File('${directory.path}/app.log');
    await current.writeAsString('$line\n', mode: FileMode.append, flush: true);
    if (await current.length() <= maxBytes) return;
    final File previous = File('${directory.path}/app.log.1');
    if (previous.existsSync()) previous.deleteSync();
    current.renameSync(previous.path);
  }
}

class CrashFile {
  static File _file(Directory directory) =>
      File('${directory.path}/crash.json');

  static bool pending(Directory directory) => _file(directory).existsSync();

  static Future<void> write(
    Directory directory,
    Object error,
    StackTrace stack,
  ) async {
    await _file(directory).writeAsString(
      jsonEncode(<String, String>{
        'error': redactSecrets('$error'),
        'stack': redactSecrets('$stack'),
        'at': DateTime.now().toUtc().toIso8601String(),
      }),
      flush: true,
    );
  }

  static Future<void> clear(Directory directory) async {
    final File file = _file(directory);
    if (file.existsSync()) await file.delete();
  }
}

void installDiagnosticsHooks(Directory directory) {
  final FlutterExceptionHandler? previous = FlutterError.onError;
  FlutterError.onError = (FlutterErrorDetails details) {
    unawaited(
      CrashFile.write(
        directory,
        details.exception,
        details.stack ?? StackTrace.empty,
      ),
    );
    RcLog.write(details.exceptionAsString());
    previous?.call(details);
  };
  PlatformDispatcher.instance.onError = (Object error, StackTrace stack) {
    unawaited(CrashFile.write(directory, error, stack));
    RcLog.write('$error');
    return false;
  };
}
