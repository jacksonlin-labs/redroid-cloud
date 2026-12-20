import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/protocol/rc_input/codec.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart';

void main() {
  test('rc-input golden fixtures encode and decode', () {
    final Directory dir = Directory(
      '${Directory.current.path}/../protocol/rc-input/fixtures',
    );
    expect(dir.existsSync(), isTrue, reason: dir.path);

    final List<FileSystemEntity> files = dir.listSync()
      ..sort(
        (FileSystemEntity a, FileSystemEntity b) => a.path.compareTo(b.path),
      );
    int caseCount = 0;

    for (final FileSystemEntity entity in files) {
      if (entity is! File || !entity.path.endsWith('.json')) {
        continue;
      }
      final Object? parsed = jsonDecode(entity.readAsStringSync());
      final List<dynamic> cases = parsed is List<dynamic>
          ? parsed
          : <dynamic>[parsed];
      for (final dynamic raw in cases) {
        caseCount += 1;
        final Map<String, dynamic> fixture = raw as Map<String, dynamic>;
        final String name =
            '${entity.uri.pathSegments.last}:${fixture['name']}';
        final Uint8List bytes = _hexToBytes(fixture['hex'] as String);
        if (fixture['invalid'] == true) {
          expect(
            () => decode(bytes),
            throwsA(isA<RcProtocolException>()),
            reason: name,
          );
          continue;
        }
        final RcMessage expected = _fromDecoded(
          fixture['decoded'] as Map<String, dynamic>,
        );
        expect(decode(bytes), expected, reason: 'decode $name');
        expect(
          _bytesToHex(encode(expected)),
          fixture['hex'],
          reason: 'encode $name',
        );
      }
    }

    stdout.writeln('rc-input fixture cases: $caseCount');
    expect(caseCount, greaterThanOrEqualTo(42));
  });
}

Uint8List _hexToBytes(String hex) {
  if (hex.length.isOdd) {
    throw FormatException('odd hex length: $hex');
  }
  final Uint8List out = Uint8List(hex.length ~/ 2);
  for (int i = 0; i < out.length; i++) {
    out[i] = int.parse(hex.substring(i * 2, i * 2 + 2), radix: 16);
  }
  return out;
}

String _bytesToHex(Uint8List bytes) {
  final StringBuffer buffer = StringBuffer();
  for (final int b in bytes) {
    buffer.write(b.toRadixString(16).padLeft(2, '0'));
  }
  return buffer.toString();
}

RcMessage _fromDecoded(Map<String, dynamic> decoded) {
  switch (decoded['type'] as String) {
    case 'TOUCH':
      return Touch(
        action: _touchAction(decoded['action'] as String),
        slot: decoded['slot'] as int,
        x: decoded['x'] as int,
        y: decoded['y'] as int,
        pressure: decoded['pressure'] as int,
        epoch: decoded['epoch'] as int,
      );
    case 'TOUCH_MOVE_BATCH':
      return TouchMoveBatch(
        epoch: decoded['epoch'] as int,
        points: (decoded['points'] as List<dynamic>).map((dynamic p) {
          final Map<String, dynamic> point = p as Map<String, dynamic>;
          return TouchPoint(
            slot: point['slot'] as int,
            x: point['x'] as int,
            y: point['y'] as int,
            pressure: point['pressure'] as int,
          );
        }).toList(),
      );
    case 'KEY':
      return Key(
        seq: decoded['seq'] as int,
        action: _keyAction(decoded['action'] as String),
        keycode: decoded['keycode'] as int,
        metaState: decoded['metaState'] as int,
      );
    case 'TEXT':
      return TextInput(
        seq: decoded['seq'] as int,
        text: decoded['text'] as String,
      );
    case 'SCROLL':
      return Scroll(
        x: decoded['x'] as int,
        y: decoded['y'] as int,
        h: decoded['h'] as int,
        v: decoded['v'] as int,
        epoch: decoded['epoch'] as int,
      );
    case 'CLIPBOARD_SET':
      return ClipboardSet(
        seq: decoded['seq'] as int,
        paste: decoded['paste'] as bool,
        text: decoded['text'] as String,
      );
    case 'ACTION':
      return DeviceAction(
        seq: decoded['seq'] as int,
        action: _deviceAction(decoded['action'] as String),
        packageName: decoded['packageName'] as String?,
      );
    case 'PING':
      return Ping(
        seq: decoded['seq'] as int,
        clientTs: decoded['clientTs'] as int,
      );
    case 'VIDEO_META':
      return VideoMeta(
        epoch: decoded['epoch'] as int,
        width: decoded['width'] as int,
        height: decoded['height'] as int,
      );
    case 'CLIPBOARD':
      return ClipboardUpdate(text: decoded['text'] as String);
    case 'ACK':
      return Ack(seq: decoded['seq'] as int, status: decoded['status'] as int);
    case 'ERROR':
      return RcError(
        seq: decoded['seq'] as int,
        code: decoded['code'] as String,
      );
    case 'SESSION_ENDED':
      return SessionEnded(reason: decoded['reason'] as String);
    case 'PONG':
      return Pong(
        seq: decoded['seq'] as int,
        clientTs: decoded['clientTs'] as int,
      );
    default:
      throw ArgumentError('unknown decoded type ${decoded['type']}');
  }
}

RcTouchAction _touchAction(String value) {
  switch (value) {
    case 'down':
      return RcTouchAction.down;
    case 'up':
      return RcTouchAction.up;
    case 'move':
      return RcTouchAction.move;
    case 'cancel':
      return RcTouchAction.cancel;
    default:
      throw ArgumentError(value);
  }
}

RcKeyAction _keyAction(String value) {
  switch (value) {
    case 'down':
      return RcKeyAction.down;
    case 'up':
      return RcKeyAction.up;
    case 'press':
      return RcKeyAction.press;
    default:
      throw ArgumentError(value);
  }
}

RcDeviceActionKind _deviceAction(String value) {
  switch (value) {
    case 'BACK_OR_SCREEN_ON':
      return RcDeviceActionKind.backOrScreenOn;
    case 'EXPAND_NOTIFICATIONS':
      return RcDeviceActionKind.expandNotifications;
    case 'EXPAND_SETTINGS':
      return RcDeviceActionKind.expandSettings;
    case 'COLLAPSE_PANELS':
      return RcDeviceActionKind.collapsePanels;
    case 'ROTATE':
      return RcDeviceActionKind.rotate;
    case 'RESET_VIDEO':
      return RcDeviceActionKind.resetVideo;
    case 'START_APP':
      return RcDeviceActionKind.startApp;
    default:
      throw ArgumentError(value);
  }
}
