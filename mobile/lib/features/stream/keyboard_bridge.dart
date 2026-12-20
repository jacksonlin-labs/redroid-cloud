import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import 'package:redroid_mobile/protocol/rc_input/messages.dart' as rc;

const String keyboardPlaceholder = '\u200b';
const int keycodeDel = 67;
const int keycodeEnter = 66;

class KeyboardEdit {
  const KeyboardEdit({
    required this.messages,
    required this.restorePlaceholder,
  });

  final List<rc.RcMessage> messages;
  final bool restorePlaceholder;
}

/// Turns a hidden text field into rc-input TEXT and KEY messages.
class KeyboardBridge {
  int _textSeq = 0;
  int _keySeq = 0;

  KeyboardEdit onChanged({required String text, required TextRange composing}) {
    if (_isComposing(composing)) {
      return const KeyboardEdit(
        messages: <rc.RcMessage>[],
        restorePlaceholder: false,
      );
    }
    if (text.isEmpty) {
      return KeyboardEdit(
        messages: <rc.RcMessage>[_key(keycodeDel)],
        restorePlaceholder: true,
      );
    }
    final String committed = _committed(text);
    if (committed.isEmpty || _utf8Length(committed) > 4096) {
      return KeyboardEdit(
        messages: const <rc.RcMessage>[],
        restorePlaceholder: committed.isNotEmpty,
      );
    }
    return KeyboardEdit(
      messages: <rc.RcMessage>[_text(committed)],
      restorePlaceholder: true,
    );
  }

  List<rc.RcMessage> onEnter() => <rc.RcMessage>[_key(keycodeEnter)];

  bool _isComposing(TextRange composing) {
    return composing.isValid && !composing.isCollapsed;
  }

  String _committed(String text) {
    if (text.startsWith(keyboardPlaceholder)) {
      return text.substring(keyboardPlaceholder.length);
    }
    return text;
  }

  int _utf8Length(String text) => utf8.encode(text).length;

  rc.Key _key(int keycode) {
    final int seq = _keySeq;
    _keySeq = (_keySeq + 1) & 0xffff;
    return rc.Key(
      seq: seq,
      action: rc.RcKeyAction.press,
      keycode: keycode,
      metaState: 0,
    );
  }

  rc.TextInput _text(String text) {
    final int seq = _textSeq;
    _textSeq = (_textSeq + 1) & 0xffff;
    return rc.TextInput(seq: seq, text: text);
  }
}

class HiddenKeyboard extends StatefulWidget {
  const HiddenKeyboard({
    required this.onSend,
    required this.onBindShow,
    super.key,
  });

  final Future<void> Function(rc.RcMessage message) onSend;
  final void Function(VoidCallback show) onBindShow;

  @override
  State<HiddenKeyboard> createState() => _HiddenKeyboardState();
}

class _HiddenKeyboardState extends State<HiddenKeyboard> {
  final KeyboardBridge _bridge = KeyboardBridge();
  final TextEditingController _controller = TextEditingController(
    text: keyboardPlaceholder,
  );
  final FocusNode _focus = FocusNode();
  bool _applying = false;

  @override
  void initState() {
    super.initState();
    widget.onBindShow(_show);
  }

  @override
  void didUpdateWidget(HiddenKeyboard oldWidget) {
    super.didUpdateWidget(oldWidget);
    widget.onBindShow(_show);
  }

  @override
  void dispose() {
    widget.onBindShow(_noop);
    _focus.dispose();
    _controller.dispose();
    super.dispose();
  }

  void _show() {
    _focus.requestFocus();
  }

  void _changed(String text) {
    if (_applying) return;
    final KeyboardEdit edit = _bridge.onChanged(
      text: text,
      composing: _controller.value.composing,
    );
    _emit(edit.messages);
    if (edit.restorePlaceholder) _restore();
  }

  void _submitted(String _) {
    _emit(_bridge.onEnter());
    _restore();
  }

  void _restore() {
    _applying = true;
    _controller.value = const TextEditingValue(
      text: keyboardPlaceholder,
      selection: TextSelection.collapsed(offset: keyboardPlaceholder.length),
    );
    _applying = false;
  }

  void _emit(List<rc.RcMessage> messages) {
    for (final rc.RcMessage message in messages) {
      unawaited(widget.onSend(message));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Positioned(
      left: -8,
      top: -8,
      width: 1,
      height: 1,
      child: TextField(
        key: const Key('hidden-keyboard'),
        controller: _controller,
        focusNode: _focus,
        showCursor: false,
        style: const TextStyle(color: Colors.transparent, fontSize: 1),
        decoration: const InputDecoration(
          border: InputBorder.none,
          isCollapsed: true,
          contentPadding: EdgeInsets.zero,
        ),
        onChanged: _changed,
        onSubmitted: _submitted,
      ),
    );
  }
}

void _noop() {}
