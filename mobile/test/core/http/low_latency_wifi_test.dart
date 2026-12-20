import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/diagnostics/rc_log.dart';
import 'package:redroid_mobile/core/http/low_latency_wifi.dart';
import 'package:redroid_mobile/features/session/control_page.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  final List<String> calls = <String>[];

  setUp(calls.clear);

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      ..setMockMethodCallHandler(LowLatencyWifi.channel, null)
      ..setMockMethodCallHandler(
        const MethodChannel('dev.fluttercommunity.plus/wakelock'),
        null,
      );
  });

  void record(MethodChannel channel, {Object? error}) {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (MethodCall call) async {
          calls.add('${channel.name}:${call.method}');
          if (error != null) throw error;
          return null;
        });
  }

  test('the control page wake holds the Wi-Fi lock and releases it', () async {
    record(LowLatencyWifi.channel);

    final PluginScreenWake wake = PluginScreenWake();
    // wakelock_plus talks Pigeon, not this channel; its missing host in a
    // unit test is not what is under test here.
    await wake.enable().catchError((Object _) {});
    await wake.disable().catchError((Object _) {});

    expect(calls, <String>[
      'rc/low_latency_wifi:acquire',
      'rc/low_latency_wifi:release',
    ]);
  });

  test('no native side (iOS, tests) is a no-op, not an error', () async {
    await LowLatencyWifi.acquire();
    await LowLatencyWifi.release();
  });

  test('a refused lock does not fail the control page', () async {
    record(
      LowLatencyWifi.channel,
      error: PlatformException(code: 'SecurityException'),
    );

    await LowLatencyWifi.acquire();

    expect(calls, <String>['rc/low_latency_wifi:acquire']);
    expect(
      RcLog.ring.lines.last,
      contains('low-latency Wi-Fi acquire refused: SecurityException'),
    );
  });
}
