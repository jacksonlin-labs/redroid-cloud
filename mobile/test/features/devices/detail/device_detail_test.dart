import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/devices/detail/device_detail_page.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  testWidgets('the primary button follows the four availability states', (
    WidgetTester tester,
  ) async {
    await _pump(tester, _row(tone: DeviceTone.idle, chevron: true));
    expect(find.text('连接'), findsOneWidget);
    expect(
      tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
      isNotNull,
    );

    await _pump(
      tester,
      _row(tone: DeviceTone.idle, chevron: true, selfHere: true),
    );
    expect(find.text('继续使用'), findsOneWidget);

    await _pump(
      tester,
      _row(tone: DeviceTone.occupied, lock: true, elsewhere: true),
    );
    expect(find.text('释放并连接'), findsOneWidget);

    await _pump(
      tester,
      _row(tone: DeviceTone.occupied, lock: true, occupant: 'bob'),
    );
    expect(find.text('bob 使用中'), findsWidgets);
    expect(
      tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
      isNull,
    );
  });

  testWidgets('quick actions follow capabilities', (WidgetTester tester) async {
    await _pump(tester, _row(tone: DeviceTone.idle, chevron: true));
    expect(find.text('安装应用'), findsNothing);
    expect(find.text('快捷操作'), findsNothing);

    await _pump(
      tester,
      _row(tone: DeviceTone.idle, chevron: true),
      capabilities: const Capabilities(
        apiVersion: 2,
        features: <String>{'mobile.tools'},
        scopes: <String>{'control:app:install', 'control:device:reboot'},
      ),
    );
    expect(find.text('安装应用'), findsOneWidget);
    expect(find.text('重启'), findsOneWidget);
    expect(find.text('上传文件'), findsNothing);
    expect(find.text('应用管理'), findsNothing);
  });
}

DeviceRow _row({
  required DeviceTone tone,
  bool chevron = false,
  bool lock = false,
  bool selfHere = false,
  bool elsewhere = false,
  String? occupant,
}) {
  return DeviceRow(
    id: 'ins-1',
    displayName: '前台机',
    tone: tone,
    showLock: lock,
    showChevron: chevron,
    promptReleaseElsewhere: elsewhere,
    androidRelease: '14',
    occupant: occupant,
    selfHere: selfHere,
    elsewhereSessionId: elsewhere ? 'session-1' : null,
  );
}

Future<void> _pump(
  WidgetTester tester,
  DeviceRow row, {
  Capabilities capabilities = const Capabilities(),
}) async {
  await tester.pumpWidget(
    MaterialApp(
      locale: const Locale('zh'),
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const <LocalizationsDelegate<Object>>[
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      theme: rcTheme(Brightness.light),
      home: DeviceDetailBody(
        instanceId: row.id,
        row: row,
        capabilities: capabilities,
      ),
    ),
  );
  await tester.pumpAndSettle();
}
