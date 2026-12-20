import 'dart:async';

import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';

/// Marks the end of a cold start (00 §7: signed in, device list interactive)
/// with Android's `Activity.reportFullyDrawn()`, which the system logs as
/// `Fully drawn …: +1s234ms` from process start. `scripts/mobile/bench-cold-start.sh`
/// reads that line; an integration test cannot, because it runs inside a
/// process that is already up. Once per process; iOS has no equivalent and
/// ignores it.
abstract final class StartupMark {
  static const MethodChannel channel = MethodChannel(
    'cloud.redroid.mobile/device',
  );
  static bool _reported = false;

  static void deviceListShown() {
    if (_reported) return;
    _reported = true;
    SchedulerBinding.instance
      ..addPostFrameCallback((Duration _) {
        unawaited(_report());
      })
      ..ensureVisualUpdate();
  }

  static Future<void> _report() async {
    try {
      await channel.invokeMethod<void>('reportFullyDrawn');
    } on MissingPluginException {
      return;
    } on PlatformException {
      return;
    }
  }
}
