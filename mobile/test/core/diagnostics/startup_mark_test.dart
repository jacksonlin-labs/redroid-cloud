import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/diagnostics/startup_mark.dart';

void main() {
  testWidgets('reports fully drawn once, after the frame', (
    WidgetTester tester,
  ) async {
    final List<String> calls = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      StartupMark.channel,
      (MethodCall call) async {
        calls.add(call.method);
        return null;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        StartupMark.channel,
        null,
      ),
    );

    StartupMark.deviceListShown();
    expect(calls, isEmpty);
    await tester.pump();
    StartupMark.deviceListShown();
    await tester.pump();

    expect(calls, <String>['reportFullyDrawn']);
  });
}
