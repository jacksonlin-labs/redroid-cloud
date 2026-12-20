import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/session/control/switch_sheet.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  testWidgets('confirming a device asks to release the current one first', (
    WidgetTester tester,
  ) async {
    String? switched;
    await tester.pumpWidget(
      _app(
        SwitchDeviceSheet(
          currentName: 'QA-03',
          devices: <DeviceRow>[_row('qa-05', 'QA-05')],
          onSwitch: (String id) => switched = id,
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(
      tester.getSize(find.byKey(const Key('switch-device-qa-05'))).height,
      64,
    );
    await tester.tap(find.byKey(const Key('switch-device-qa-05')));
    await tester.pumpAndSettle();
    expect(find.text('释放 QA-03 并连接 QA-05？'), findsOneWidget);
    await tester.tap(find.text('释放并连接'));
    await tester.pumpAndSettle();
    expect(switched, 'qa-05');
  });

  testWidgets('cancel keeps the current device', (WidgetTester tester) async {
    String? switched;
    await tester.pumpWidget(
      _app(
        SwitchDeviceSheet(
          currentName: 'QA-03',
          devices: <DeviceRow>[_row('qa-05', 'QA-05')],
          onSwitch: (String id) => switched = id,
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('switch-device-qa-05')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(switched, isNull);
  });
}

DeviceRow _row(String id, String name) {
  return DeviceRow(
    id: id,
    displayName: name,
    tone: DeviceTone.idle,
    showLock: false,
    showChevron: true,
    promptReleaseElsewhere: false,
    androidRelease: '14',
    occupant: null,
  );
}

Widget _app(Widget home) {
  return MaterialApp(
    locale: const Locale('zh'),
    supportedLocales: AppLocalizations.supportedLocales,
    localizationsDelegates: const <LocalizationsDelegate<Object>>[
      AppLocalizations.delegate,
      GlobalMaterialLocalizations.delegate,
      GlobalWidgetsLocalizations.delegate,
      GlobalCupertinoLocalizations.delegate,
    ],
    home: Scaffold(body: home),
  );
}
