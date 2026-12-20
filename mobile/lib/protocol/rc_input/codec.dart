import 'dart:convert';
import 'dart:typed_data';

import 'package:redroid_mobile/protocol/rc_input/messages.dart';

const int rcTypeTouch = 0x01;
const int rcTypeTouchMoveBatch = 0x02;
const int rcTypeKey = 0x03;
const int rcTypeText = 0x04;
const int rcTypeScroll = 0x05;
const int rcTypeClipboardSet = 0x06;
const int rcTypeAction = 0x07;
const int rcTypePing = 0x08;
const int rcTypeVideoMeta = 0x81;
const int rcTypeClipboard = 0x82;
const int rcTypeAck = 0x83;
const int rcTypeError = 0x84;
const int rcTypeSessionEnded = 0x85;
const int rcTypePong = 0x88;

final RegExp _startAppPackage = RegExp(
  r'^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$',
);

const Set<String> _sessionEndedReasons = <String>{
  'CONTROL_SESSION_RELEASED',
  'CONTROL_SESSION_REVOKED',
  'STREAM_CLOSED_BY_CLIENT',
  'DEVICE_UNAVAILABLE',
  'SCRCPY_EXITED',
  'BACKPRESSURE_LIMIT',
  'GATEWAY_SHUTDOWN',
};

Uint8List encode(RcMessage message) {
  switch (message) {
    case Touch():
      return _encodeTouch(message);
    case TouchMoveBatch():
      return _encodeTouchMoveBatch(message);
    case Key():
      return _encodeKey(message);
    case TextInput():
      return _encodeText(message);
    case Scroll():
      return _encodeScroll(message);
    case ClipboardSet():
      return _encodeClipboardSet(message);
    case DeviceAction():
      return _encodeDeviceAction(message);
    case Ping():
      return _encodePing(message);
    case VideoMeta():
      return _encodeVideoMeta(message);
    case ClipboardUpdate():
      return _encodeClipboardUpdate(message);
    case Ack():
      return _encodeAck(message);
    case RcError():
      return _encodeError(message);
    case SessionEnded():
      return _encodeSessionEnded(message);
    case Pong():
      return _encodePong(message);
  }
}

RcMessage decode(Uint8List bytes) {
  if (bytes.isEmpty) {
    throw const RcProtocolException('empty message');
  }
  switch (bytes[0]) {
    case rcTypeTouch:
      return _decodeTouch(bytes);
    case rcTypeTouchMoveBatch:
      return _decodeTouchMoveBatch(bytes);
    case rcTypeKey:
      return _decodeKey(bytes);
    case rcTypeText:
      return _decodeText(bytes);
    case rcTypeScroll:
      return _decodeScroll(bytes);
    case rcTypeClipboardSet:
      return _decodeClipboardSet(bytes);
    case rcTypeAction:
      return _decodeDeviceAction(bytes);
    case rcTypePing:
      return _decodePing(bytes);
    case rcTypeVideoMeta:
      return _decodeVideoMeta(bytes);
    case rcTypeClipboard:
      return _decodeClipboardUpdate(bytes);
    case rcTypeAck:
      return _decodeAck(bytes);
    case rcTypeError:
      return _decodeError(bytes);
    case rcTypeSessionEnded:
      return _decodeSessionEnded(bytes);
    case rcTypePong:
      return _decodePong(bytes);
    default:
      throw RcProtocolException('unsupported type ${bytes[0]}');
  }
}

ByteData _view(Uint8List bytes) {
  return ByteData.sublistView(bytes);
}

void _requireExact(Uint8List bytes, int length, String name) {
  if (bytes.length != length) {
    throw RcProtocolException('$name length ${bytes.length} != $length');
  }
}

void _requireMin(Uint8List bytes, int length, String name) {
  if (bytes.length < length) {
    throw RcProtocolException('$name truncated');
  }
}

void _u16Range(int value, String name) {
  if (value < 0 || value > 0xffff) {
    throw RcProtocolException('$name out of range');
  }
}

void _u8Range(int value, String name) {
  if (value < 0 || value > 0xff) {
    throw RcProtocolException('$name out of range');
  }
}

void _u32Range(int value, String name) {
  if (value < 0 || value > 0xffffffff) {
    throw RcProtocolException('$name out of range');
  }
}

void _slotRange(int slot) {
  if (slot < 0 || slot > 9) {
    throw const RcProtocolException('slot out of range');
  }
}

bool _isAscii(String value) {
  for (int i = 0; i < value.length; i++) {
    if (value.codeUnitAt(i) > 0x7f) {
      return false;
    }
  }
  return true;
}

Uint8List _encodeTouch(Touch message) {
  _slotRange(message.slot);
  _u16Range(message.x, 'x');
  _u16Range(message.y, 'y');
  _u8Range(message.pressure, 'pressure');
  _u16Range(message.epoch, 'epoch');
  final Uint8List out = Uint8List(10);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeTouch);
  data.setUint8(1, message.action.index);
  data.setUint8(2, message.slot);
  data.setUint16(3, message.x, Endian.big);
  data.setUint16(5, message.y, Endian.big);
  data.setUint8(7, message.pressure);
  data.setUint16(8, message.epoch, Endian.big);
  return out;
}

Touch _decodeTouch(Uint8List bytes) {
  _requireExact(bytes, 10, 'TOUCH');
  final ByteData data = _view(bytes);
  final int actionRaw = data.getUint8(1);
  if (actionRaw >= RcTouchAction.values.length) {
    throw const RcProtocolException('TOUCH action unsupported');
  }
  final int slot = data.getUint8(2);
  _slotRange(slot);
  return Touch(
    action: RcTouchAction.values[actionRaw],
    slot: slot,
    x: data.getUint16(3, Endian.big),
    y: data.getUint16(5, Endian.big),
    pressure: data.getUint8(7),
    epoch: data.getUint16(8, Endian.big),
  );
}

Uint8List _encodeTouchMoveBatch(TouchMoveBatch message) {
  _u16Range(message.epoch, 'epoch');
  if (message.points.isEmpty || message.points.length > 10) {
    throw const RcProtocolException('TOUCH_MOVE_BATCH n out of range');
  }
  final Uint8List out = Uint8List(4 + 6 * message.points.length);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeTouchMoveBatch);
  data.setUint16(1, message.epoch, Endian.big);
  data.setUint8(3, message.points.length);
  int offset = 4;
  for (final TouchPoint point in message.points) {
    _slotRange(point.slot);
    _u16Range(point.x, 'x');
    _u16Range(point.y, 'y');
    _u8Range(point.pressure, 'pressure');
    data.setUint8(offset, point.slot);
    data.setUint16(offset + 1, point.x, Endian.big);
    data.setUint16(offset + 3, point.y, Endian.big);
    data.setUint8(offset + 5, point.pressure);
    offset += 6;
  }
  return out;
}

TouchMoveBatch _decodeTouchMoveBatch(Uint8List bytes) {
  _requireMin(bytes, 4, 'TOUCH_MOVE_BATCH');
  final ByteData data = _view(bytes);
  final int count = data.getUint8(3);
  if (count < 1 || count > 10) {
    throw const RcProtocolException('TOUCH_MOVE_BATCH n out of range');
  }
  _requireExact(bytes, 4 + 6 * count, 'TOUCH_MOVE_BATCH');
  final List<TouchPoint> points = <TouchPoint>[];
  int offset = 4;
  for (int i = 0; i < count; i++) {
    final int slot = data.getUint8(offset);
    _slotRange(slot);
    points.add(
      TouchPoint(
        slot: slot,
        x: data.getUint16(offset + 1, Endian.big),
        y: data.getUint16(offset + 3, Endian.big),
        pressure: data.getUint8(offset + 5),
      ),
    );
    offset += 6;
  }
  return TouchMoveBatch(epoch: data.getUint16(1, Endian.big), points: points);
}

Uint8List _encodeKey(Key message) {
  _u16Range(message.seq, 'seq');
  _u16Range(message.keycode, 'keycode');
  _u32Range(message.metaState, 'metaState');
  final Uint8List out = Uint8List(10);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeKey);
  data.setUint16(1, message.seq, Endian.big);
  data.setUint8(3, message.action.index);
  data.setUint16(4, message.keycode, Endian.big);
  data.setUint32(6, message.metaState, Endian.big);
  return out;
}

Key _decodeKey(Uint8List bytes) {
  _requireExact(bytes, 10, 'KEY');
  final ByteData data = _view(bytes);
  final int actionRaw = data.getUint8(3);
  if (actionRaw >= RcKeyAction.values.length) {
    throw const RcProtocolException('KEY action unsupported');
  }
  return Key(
    seq: data.getUint16(1, Endian.big),
    action: RcKeyAction.values[actionRaw],
    keycode: data.getUint16(4, Endian.big),
    metaState: data.getUint32(6, Endian.big),
  );
}

Uint8List _encodeText(TextInput message) {
  _u16Range(message.seq, 'seq');
  final List<int> utf8Bytes = utf8.encode(message.text);
  if (utf8Bytes.isEmpty || utf8Bytes.length > 4096) {
    throw const RcProtocolException('TEXT length out of range');
  }
  final Uint8List out = Uint8List(5 + utf8Bytes.length);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeText);
  data.setUint16(1, message.seq, Endian.big);
  data.setUint16(3, utf8Bytes.length, Endian.big);
  out.setRange(5, out.length, utf8Bytes);
  return out;
}

TextInput _decodeText(Uint8List bytes) {
  _requireMin(bytes, 5, 'TEXT');
  final ByteData data = _view(bytes);
  final int length = data.getUint16(3, Endian.big);
  if (length < 1 || length > 4096) {
    throw const RcProtocolException('TEXT length out of range');
  }
  _requireExact(bytes, 5 + length, 'TEXT');
  return TextInput(
    seq: data.getUint16(1, Endian.big),
    text: utf8.decode(bytes.sublist(5)),
  );
}

Uint8List _encodeScroll(Scroll message) {
  _u16Range(message.x, 'x');
  _u16Range(message.y, 'y');
  if (message.h < -4096 || message.h > 4096) {
    throw const RcProtocolException('SCROLL h out of range');
  }
  if (message.v < -4096 || message.v > 4096) {
    throw const RcProtocolException('SCROLL v out of range');
  }
  _u16Range(message.epoch, 'epoch');
  final Uint8List out = Uint8List(11);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeScroll);
  data.setUint16(1, message.x, Endian.big);
  data.setUint16(3, message.y, Endian.big);
  data.setInt16(5, message.h, Endian.big);
  data.setInt16(7, message.v, Endian.big);
  data.setUint16(9, message.epoch, Endian.big);
  return out;
}

Scroll _decodeScroll(Uint8List bytes) {
  _requireExact(bytes, 11, 'SCROLL');
  final ByteData data = _view(bytes);
  final int h = data.getInt16(5, Endian.big);
  final int v = data.getInt16(7, Endian.big);
  if (h < -4096 || h > 4096 || v < -4096 || v > 4096) {
    throw const RcProtocolException('SCROLL delta out of range');
  }
  return Scroll(
    x: data.getUint16(1, Endian.big),
    y: data.getUint16(3, Endian.big),
    h: h,
    v: v,
    epoch: data.getUint16(9, Endian.big),
  );
}

Uint8List _encodeClipboardSet(ClipboardSet message) {
  _u16Range(message.seq, 'seq');
  final List<int> utf8Bytes = utf8.encode(message.text);
  if (utf8Bytes.length > 262000) {
    throw const RcProtocolException('CLIPBOARD_SET length out of range');
  }
  final Uint8List out = Uint8List(8 + utf8Bytes.length);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeClipboardSet);
  data.setUint16(1, message.seq, Endian.big);
  data.setUint8(3, message.paste ? 1 : 0);
  data.setUint32(4, utf8Bytes.length, Endian.big);
  out.setRange(8, out.length, utf8Bytes);
  return out;
}

ClipboardSet _decodeClipboardSet(Uint8List bytes) {
  _requireMin(bytes, 8, 'CLIPBOARD_SET');
  final ByteData data = _view(bytes);
  final int pasteRaw = data.getUint8(3);
  if (pasteRaw > 1) {
    throw const RcProtocolException('CLIPBOARD_SET paste invalid');
  }
  final int length = data.getUint32(4, Endian.big);
  if (length > 262000) {
    throw const RcProtocolException('CLIPBOARD_SET length out of range');
  }
  _requireExact(bytes, 8 + length, 'CLIPBOARD_SET');
  return ClipboardSet(
    seq: data.getUint16(1, Endian.big),
    paste: pasteRaw == 1,
    text: utf8.decode(bytes.sublist(8)),
  );
}

int _deviceActionWire(RcDeviceActionKind action) {
  switch (action) {
    case RcDeviceActionKind.backOrScreenOn:
      return 1;
    case RcDeviceActionKind.expandNotifications:
      return 2;
    case RcDeviceActionKind.expandSettings:
      return 3;
    case RcDeviceActionKind.collapsePanels:
      return 4;
    case RcDeviceActionKind.rotate:
      return 5;
    case RcDeviceActionKind.resetVideo:
      return 6;
    case RcDeviceActionKind.startApp:
      return 7;
  }
}

RcDeviceActionKind _deviceActionFromWire(int value) {
  switch (value) {
    case 1:
      return RcDeviceActionKind.backOrScreenOn;
    case 2:
      return RcDeviceActionKind.expandNotifications;
    case 3:
      return RcDeviceActionKind.expandSettings;
    case 4:
      return RcDeviceActionKind.collapsePanels;
    case 5:
      return RcDeviceActionKind.rotate;
    case 6:
      return RcDeviceActionKind.resetVideo;
    case 7:
      return RcDeviceActionKind.startApp;
    default:
      throw const RcProtocolException('ACTION unsupported');
  }
}

Uint8List _encodeDeviceAction(DeviceAction message) {
  _u16Range(message.seq, 'seq');
  final int action = _deviceActionWire(message.action);
  if (message.action != RcDeviceActionKind.startApp) {
    if (message.packageName != null) {
      throw const RcProtocolException('ACTION package not allowed');
    }
    final Uint8List out = Uint8List(4);
    final ByteData data = ByteData.sublistView(out);
    data.setUint8(0, rcTypeAction);
    data.setUint16(1, message.seq, Endian.big);
    data.setUint8(3, action);
    return out;
  }
  final String packageName = message.packageName ?? '';
  if (!_startAppPackage.hasMatch(packageName) || !_isAscii(packageName)) {
    throw const RcProtocolException('START_APP package invalid');
  }
  if (packageName.length > 255) {
    throw const RcProtocolException('START_APP package too long');
  }
  final List<int> asciiBytes = ascii.encode(packageName);
  final Uint8List out = Uint8List(5 + asciiBytes.length);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeAction);
  data.setUint16(1, message.seq, Endian.big);
  data.setUint8(3, action);
  data.setUint8(4, asciiBytes.length);
  out.setRange(5, out.length, asciiBytes);
  return out;
}

DeviceAction _decodeDeviceAction(Uint8List bytes) {
  _requireMin(bytes, 4, 'ACTION');
  final ByteData data = _view(bytes);
  final RcDeviceActionKind action = _deviceActionFromWire(data.getUint8(3));
  if (action != RcDeviceActionKind.startApp) {
    _requireExact(bytes, 4, 'ACTION');
    return DeviceAction(seq: data.getUint16(1, Endian.big), action: action);
  }
  _requireMin(bytes, 5, 'ACTION');
  final int length = data.getUint8(4);
  _requireExact(bytes, 5 + length, 'ACTION');
  final String packageName = ascii.decode(bytes.sublist(5));
  if (!_startAppPackage.hasMatch(packageName)) {
    throw const RcProtocolException('START_APP package invalid');
  }
  return DeviceAction(
    seq: data.getUint16(1, Endian.big),
    action: action,
    packageName: packageName,
  );
}

Uint8List _encodePing(Ping message) {
  _u16Range(message.seq, 'seq');
  _u32Range(message.clientTs, 'clientTs');
  final Uint8List out = Uint8List(7);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypePing);
  data.setUint16(1, message.seq, Endian.big);
  data.setUint32(3, message.clientTs, Endian.big);
  return out;
}

Ping _decodePing(Uint8List bytes) {
  _requireExact(bytes, 7, 'PING');
  final ByteData data = _view(bytes);
  return Ping(
    seq: data.getUint16(1, Endian.big),
    clientTs: data.getUint32(3, Endian.big),
  );
}

Uint8List _encodeVideoMeta(VideoMeta message) {
  _u16Range(message.epoch, 'epoch');
  _u16Range(message.width, 'width');
  _u16Range(message.height, 'height');
  final Uint8List out = Uint8List(7);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeVideoMeta);
  data.setUint16(1, message.epoch, Endian.big);
  data.setUint16(3, message.width, Endian.big);
  data.setUint16(5, message.height, Endian.big);
  return out;
}

VideoMeta _decodeVideoMeta(Uint8List bytes) {
  _requireExact(bytes, 7, 'VIDEO_META');
  final ByteData data = _view(bytes);
  return VideoMeta(
    epoch: data.getUint16(1, Endian.big),
    width: data.getUint16(3, Endian.big),
    height: data.getUint16(5, Endian.big),
  );
}

Uint8List _encodeClipboardUpdate(ClipboardUpdate message) {
  final List<int> utf8Bytes = utf8.encode(message.text);
  if (utf8Bytes.length > 262000) {
    throw const RcProtocolException('CLIPBOARD length out of range');
  }
  final Uint8List out = Uint8List(5 + utf8Bytes.length);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeClipboard);
  data.setUint32(1, utf8Bytes.length, Endian.big);
  out.setRange(5, out.length, utf8Bytes);
  return out;
}

ClipboardUpdate _decodeClipboardUpdate(Uint8List bytes) {
  _requireMin(bytes, 5, 'CLIPBOARD');
  final ByteData data = _view(bytes);
  final int length = data.getUint32(1, Endian.big);
  if (length > 262000) {
    throw const RcProtocolException('CLIPBOARD length out of range');
  }
  _requireExact(bytes, 5 + length, 'CLIPBOARD');
  return ClipboardUpdate(text: utf8.decode(bytes.sublist(5)));
}

Uint8List _encodeAck(Ack message) {
  _u16Range(message.seq, 'seq');
  _u8Range(message.status, 'status');
  final Uint8List out = Uint8List(4);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeAck);
  data.setUint16(1, message.seq, Endian.big);
  data.setUint8(3, message.status);
  return out;
}

Ack _decodeAck(Uint8List bytes) {
  _requireExact(bytes, 4, 'ACK');
  final ByteData data = _view(bytes);
  return Ack(seq: data.getUint16(1, Endian.big), status: data.getUint8(3));
}

Uint8List _encodeError(RcError message) {
  _u16Range(message.seq, 'seq');
  if (message.code.isEmpty ||
      !_isAscii(message.code) ||
      message.code.length > 255) {
    throw const RcProtocolException('ERROR code invalid');
  }
  final List<int> asciiBytes = ascii.encode(message.code);
  final Uint8List out = Uint8List(4 + asciiBytes.length);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypeError);
  data.setUint16(1, message.seq, Endian.big);
  data.setUint8(3, asciiBytes.length);
  out.setRange(4, out.length, asciiBytes);
  return out;
}

RcError _decodeError(Uint8List bytes) {
  _requireMin(bytes, 4, 'ERROR');
  final ByteData data = _view(bytes);
  final int length = data.getUint8(3);
  if (length < 1) {
    throw const RcProtocolException('ERROR code empty');
  }
  _requireExact(bytes, 4 + length, 'ERROR');
  return RcError(
    seq: data.getUint16(1, Endian.big),
    code: ascii.decode(bytes.sublist(4)),
  );
}

Uint8List _encodeSessionEnded(SessionEnded message) {
  if (!_sessionEndedReasons.contains(message.reason)) {
    throw const RcProtocolException('SESSION_ENDED reason invalid');
  }
  final List<int> asciiBytes = ascii.encode(message.reason);
  final Uint8List out = Uint8List(2 + asciiBytes.length);
  out[0] = rcTypeSessionEnded;
  out[1] = asciiBytes.length;
  out.setRange(2, out.length, asciiBytes);
  return out;
}

SessionEnded _decodeSessionEnded(Uint8List bytes) {
  _requireMin(bytes, 2, 'SESSION_ENDED');
  final int length = bytes[1];
  _requireExact(bytes, 2 + length, 'SESSION_ENDED');
  final String reason = ascii.decode(bytes.sublist(2));
  if (!_sessionEndedReasons.contains(reason)) {
    throw const RcProtocolException('SESSION_ENDED reason invalid');
  }
  return SessionEnded(reason: reason);
}

Uint8List _encodePong(Pong message) {
  _u16Range(message.seq, 'seq');
  _u32Range(message.clientTs, 'clientTs');
  final Uint8List out = Uint8List(7);
  final ByteData data = ByteData.sublistView(out);
  data.setUint8(0, rcTypePong);
  data.setUint16(1, message.seq, Endian.big);
  data.setUint32(3, message.clientTs, Endian.big);
  return out;
}

Pong _decodePong(Uint8List bytes) {
  _requireExact(bytes, 7, 'PONG');
  final ByteData data = _view(bytes);
  return Pong(
    seq: data.getUint16(1, Endian.big),
    clientTs: data.getUint32(3, Endian.big),
  );
}
