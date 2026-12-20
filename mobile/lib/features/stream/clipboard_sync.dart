import 'package:flutter/services.dart';

import 'package:redroid_mobile/protocol/rc_input/messages.dart';

/// Device clipboard arrives on its own. Local text leaves only through [pasteLocal].
class ClipboardSync {
  int _seq = 0;

  String receiveDevice(String text) => text;

  ClipboardSet? takePaste() => null;

  ClipboardSet? pasteLocal(String text) {
    if (text.isEmpty) return null;
    final int seq = _seq;
    _seq = (_seq + 1) & 0xffff;
    return ClipboardSet(seq: seq, paste: true, text: text);
  }
}

abstract class LocalClipboard {
  Future<void> write(String text);
  Future<String> read();
}

class SystemClipboard implements LocalClipboard {
  @override
  Future<void> write(String text) {
    return Clipboard.setData(ClipboardData(text: text));
  }

  @override
  Future<String> read() async {
    final ClipboardData? data = await Clipboard.getData(Clipboard.kTextPlain);
    final String? text = data?.text;
    if (text == null) return '';
    return text;
  }
}
