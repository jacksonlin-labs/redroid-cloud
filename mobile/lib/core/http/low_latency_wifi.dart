import 'package:flutter/services.dart';

import 'package:redroid_mobile/core/diagnostics/rc_log.dart';

/// Holds Android's low-latency Wi-Fi lock while a device is being controlled.
///
/// Without it the phone's Wi-Fi power save parks the radio between beacons:
/// on LAN the host-to-Pixel ICMP RTT was p50 3 ms but p95 93 ms, and the
/// App's PING/PONG p95 stuck at 43 ms against a 20 ms target (MC-T6-fix-4).
/// The lock only takes effect while the App is in the foreground with the
/// screen on, which is exactly when the control page is up.
///
/// iOS has no equivalent; the channel is not registered there and every call
/// is a no-op.
abstract final class LowLatencyWifi {
  static const MethodChannel channel = MethodChannel('rc/low_latency_wifi');

  static Future<void> acquire() => _call('acquire');

  static Future<void> release() => _call('release');

  static Future<void> _call(String method) async {
    try {
      await channel.invokeMethod<void>(method);
    } on MissingPluginException {
      return;
    } on PlatformException catch (error) {
      // A lock the system refuses only costs latency; control still works,
      // but the diagnostics bundle should say why the tail got longer.
      RcLog.write('low-latency Wi-Fi $method refused: ${error.code}');
    }
  }
}
