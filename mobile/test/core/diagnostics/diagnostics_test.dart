import 'dart:convert';
import 'dart:io';

import 'package:archive/archive.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/diagnostics/diagnostics_bundle.dart';
import 'package:redroid_mobile/core/diagnostics/log_ring.dart';
import 'package:redroid_mobile/core/diagnostics/rc_log.dart';

void main() {
  test('redacts tokens, pairing codes, and clipboard text', () {
    RcLog.ring = LogRing();
    const String pairing = 'abcdefghijABCDEFGHIJabcdefghijABCDEFGHIJabc';
    expect(pairing.length, 43);
    RcLog.write('Authorization token=supersecret');
    RcLog.write('clipboard=paste-me');
    RcLog.write('TEXT typed-secret');
    RcLog.write('pair $pairing');
    final String text = RcLog.ring.lines.join('\n');
    expect(text.contains('supersecret'), isFalse);
    expect(text.contains('paste-me'), isFalse);
    expect(text.contains('typed-secret'), isFalse);
    expect(text.contains(pairing), isFalse);
    expect(text, contains('<redacted len='));
  });

  test('diagnostics zip lists the log and the two json files', () {
    final LogRing ring = LogRing()..add('session started');
    final List<int> bytes = buildDiagnosticsZip(
      ring: ring,
      device: const <String, Object?>{
        'model': 'Pixel',
        'os': '14',
        'appVersion': '1.0.0',
        'origin': 'https://cloud.example',
      },
      lastSession: const <String, Object?>{'firstFrameMs': 12},
      extraLogs: const <String, String>{'app.log.1': 'older'},
    );
    final Archive archive = ZipDecoder().decodeBytes(bytes);
    final Set<String> names = <String>{
      for (final ArchiveFile file in archive.files) file.name,
    };
    expect(
      names,
      containsAll(<String>[
        'app.log',
        'app.log.1',
        'device.json',
        'last_session.json',
      ]),
    );
    final ArchiveFile device = archive.files.firstWhere(
      (ArchiveFile file) => file.name == 'device.json',
    );
    final String json = utf8.decode(device.content as List<int>);
    expect(json.contains('token'), isFalse);
  });

  test('a log file rolls to one backup', () async {
    final Directory dir = Directory.systemTemp.createTempSync('rc-log');
    addTearDown(() => dir.deleteSync(recursive: true));
    final FileLog log = FileLog(dir, maxBytes: 16);
    await log.append('0123456789abcdefEXTRA');
    expect(File('${dir.path}/app.log.1').existsSync(), isTrue);
    await log.append('short');
    expect(File('${dir.path}/app.log').readAsStringSync(), contains('short'));
  });
}
