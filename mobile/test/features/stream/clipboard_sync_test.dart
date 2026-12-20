import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/stream/clipboard_sync.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart';

void main() {
  test('a device clipboard is kept locally and is not sent back', () {
    final ClipboardSync sync = ClipboardSync();

    expect(sync.receiveDevice('copied on the phone'), 'copied on the phone');
    expect(sync.takePaste(), isNull);
  });

  test('paste sends one CLIPBOARD_SET only when asked', () {
    final ClipboardSync sync = ClipboardSync();
    sync.receiveDevice('from the phone');

    expect(sync.takePaste(), isNull);
    expect(
      sync.pasteLocal('from this phone'),
      const ClipboardSet(seq: 0, paste: true, text: 'from this phone'),
    );
  });

  test('an empty local clipboard is not pasted', () {
    final ClipboardSync sync = ClipboardSync();

    expect(sync.pasteLocal(''), isNull);
  });
}
