import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

class ScreenCaptured extends Notifier<bool> {
  @override
  bool build() => false;

  void update(bool captured) {
    if (state == captured) return;
    state = captured;
  }
}

final NotifierProvider<ScreenCaptured, bool> screenCapturedProvider =
    NotifierProvider<ScreenCaptured, bool>(ScreenCaptured.new);

abstract final class SecureScreen {
  static const MethodChannel channel = MethodChannel('rc/secure_screen');
  static const EventChannel events = EventChannel('rc/secure_screen/events');
  static void Function()? _stop;

  static Future<void> setSecure(bool on) async {
    try {
      await channel.invokeMethod<void>('setSecure', on);
    } on MissingPluginException {
      return;
    } on PlatformException {
      return;
    }
  }

  static void listen(void Function(bool captured) onCaptured) {
    _stop?.call();
    final subscription = events.receiveBroadcastStream().listen((
      Object? event,
    ) {
      if (event is bool) onCaptured(event);
    }, onError: (Object error) {});
    _stop = subscription.cancel;
  }
}
