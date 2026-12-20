import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/stream/keyboard_bridge.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart' as rc;

void main() {
  test('a composing range sends nothing', () {
    final KeyboardBridge bridge = KeyboardBridge();

    final KeyboardEdit edit = bridge.onChanged(
      text: '$keyboardPlaceholder你好',
      composing: const TextRange(start: 1, end: 3),
    );

    expect(edit.messages, isEmpty);
    expect(edit.restorePlaceholder, isFalse);
  });

  test('committed 你好 sends one TEXT', () {
    final KeyboardBridge bridge = KeyboardBridge();

    final KeyboardEdit edit = bridge.onChanged(
      text: '$keyboardPlaceholder你好',
      composing: TextRange.empty,
    );

    expect(edit.restorePlaceholder, isTrue);
    expect(edit.messages, hasLength(1));
    expect(edit.messages.single, const rc.TextInput(seq: 0, text: '你好'));

    final KeyboardEdit again = bridge.onChanged(
      text: keyboardPlaceholder,
      composing: TextRange.empty,
    );
    expect(again.messages, isEmpty);
  });

  test('deleting the placeholder sends KEY 67 and restores it', () {
    final KeyboardBridge bridge = KeyboardBridge();

    final KeyboardEdit edit = bridge.onChanged(
      text: '',
      composing: TextRange.empty,
    );

    expect(edit.restorePlaceholder, isTrue);
    expect(edit.messages, const <rc.RcMessage>[
      rc.Key(seq: 0, action: rc.RcKeyAction.press, keycode: 67, metaState: 0),
    ]);
  });

  test('enter sends KEY 66', () {
    final KeyboardBridge bridge = KeyboardBridge();

    expect(bridge.onEnter(), const <rc.RcMessage>[
      rc.Key(seq: 0, action: rc.RcKeyAction.press, keycode: 66, metaState: 0),
    ]);
  });
}
