import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

DeviceRow _idle(String id, String name, {List<String> groups = const []}) {
  return DeviceRow(
    id: id,
    displayName: name,
    tone: DeviceTone.idle,
    showLock: false,
    showChevron: true,
    promptReleaseElsewhere: false,
    androidRelease: '14',
    occupant: null,
    apiLevel: 34,
    groupNames: groups,
  );
}

void main() {
  testWidgets('renders the empty device list', (WidgetTester tester) async {
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: const <DeviceRow>[],
          errorMessage: null,
          onRetry: () {},
          serverName: 'Acme Cloud',
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('设备'), findsOneWidget);
    expect(find.text('Acme Cloud'), findsOneWidget);
    expect(find.text('还没有分配给你的云手机'), findsOneWidget);
    expect(find.text('请联系管理员分配设备'), findsOneWidget);
  });

  testWidgets('first load shows skeleton cards, not a spinner', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: const <DeviceRow>[],
          errorMessage: null,
          onRetry: () {},
          loading: true,
        ),
      ),
    );
    await tester.pump();

    expect(find.byType(CircularProgressIndicator), findsNothing);
    expect(find.text('还没有分配给你的云手机'), findsNothing);
  });

  testWidgets('renders an error and a retry button', (
    WidgetTester tester,
  ) async {
    var retried = false;
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: const <DeviceRow>[],
          errorMessage: '连不上平台，请确认手机和平台在同一网络',
          onRetry: () => retried = true,
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('连不上平台，请确认手机和平台在同一网络'), findsOneWidget);
    await tester.tap(find.text('重试'));
    expect(retried, isTrue);
  });

  testWidgets('an occupied phone says who holds it', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[
            classifyDevice(
              instance: const InstanceSnapshot(
                id: 'ins-1',
                displayName: '前台机',
                androidRelease: '14',
                desired: 'running',
                observed: 'available',
                publication: 'published',
                stfPresent: true,
                stfReady: true,
                stfUsing: true,
                ownerLabel: 'alice',
                activeControlSessionId: '11111111-1111-4111-8111-111111111111',
                apiLevel: 34,
                groupNames: <String>['QA 回归'],
              ),
              sessions: const <ControlSessionSnapshot>[],
              selfUserId: 'me',
            ),
          ],
          errorMessage: null,
          onRetry: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('前台机'), findsOneWidget);
    expect(find.text('alice 使用中'), findsOneWidget);
    expect(find.text('被 alice 使用中'), findsOneWidget);
    expect(find.text('Android 14 · API 34 · QA 回归'), findsOneWidget);
  });

  testWidgets('every card opens the detail page, even a busy one', (
    WidgetTester tester,
  ) async {
    final List<String> opened = <String>[];
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[
            _idle('ins-1', '前台机'),
            const DeviceRow(
              id: 'ins-2',
              displayName: '自己的机器',
              tone: DeviceTone.occupied,
              showLock: true,
              showChevron: false,
              promptReleaseElsewhere: true,
              androidRelease: '14',
              occupant: null,
              elsewhereSessionId: '22222222-2222-4222-8222-222222222222',
            ),
          ],
          errorMessage: null,
          onRetry: () {},
          onOpen: opened.add,
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('你正在其他终端使用'), findsOneWidget);
    await tester.tap(find.text('前台机'));
    await tester.tap(find.text('自己的机器'));
    await tester.pumpAndSettle();
    expect(opened, <String>['ins-1', 'ins-2']);
  });

  testWidgets('filters the list locally by display name', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[_idle('a', '前台机'), _idle('b', '库房机')],
          errorMessage: null,
          onRetry: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField), '库房');
    await tester.pump();

    expect(find.text('库房机'), findsOneWidget);
    expect(find.text('前台机'), findsNothing);
  });

  testWidgets('filter chips stay on one scrolling row and skip empty states', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[_idle('a', '前台机')],
          errorMessage: null,
          onRetry: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    final ListView chips = tester.widget<ListView>(
      find.descendant(
        of: find.byKey(const Key('devices-filters')),
        matching: find.byType(ListView),
      ),
    );
    expect(chips.scrollDirection, Axis.horizontal);
    expect(find.text('全部 1'), findsOneWidget);
    expect(find.text('空闲 1'), findsOneWidget);
    expect(find.textContaining('未运行'), findsNothing);
  });

  testWidgets('favorites get their own section', (WidgetTester tester) async {
    String? toggled;
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[_idle('a', '前台机'), _idle('b', '库房机')],
          errorMessage: null,
          onRetry: () {},
          pinned: const <String>{'b'},
          onTogglePin: (String id) => toggled = id,
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('收藏'), findsOneWidget);
    expect(find.text('全部设备'), findsOneWidget);
    expect(
      tester.getTopLeft(find.text('库房机')).dy,
      lessThan(tester.getTopLeft(find.text('前台机')).dy),
    );
    await tester.tap(find.byKey(const ValueKey<String>('pin-a')));
    expect(toggled, 'a');
  });

  testWidgets('the view toggle switches to a two-column grid', (
    WidgetTester tester,
  ) async {
    DeviceView? requested;
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[_idle('a', '前台机'), _idle('b', '库房机')],
          errorMessage: null,
          onRetry: () {},
          onViewChanged: (DeviceView view) => requested = view,
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('devices-view-toggle')));
    expect(requested, DeviceView.grid);

    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[_idle('a', '前台机'), _idle('b', '库房机')],
          errorMessage: null,
          onRetry: () {},
          view: DeviceView.grid,
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(
      tester.getTopLeft(find.text('前台机')).dy,
      tester.getTopLeft(find.text('库房机')).dy,
    );
  });

  testWidgets('a token from 0.7 offers to sign in again', (
    WidgetTester tester,
  ) async {
    var relogin = false;
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[_idle('a', '前台机')],
          errorMessage: null,
          onRetry: () {},
          promptRelogin: true,
          onRelogin: () => relogin = true,
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('重新登录以启用新功能'), findsOneWidget);
    await tester.tap(find.byKey(const Key('relogin-action')));
    expect(relogin, isTrue);
  });

  testWidgets('last used comes from the thumbnail time', (
    WidgetTester tester,
  ) async {
    final DateTime now = DateTime(2026, 9, 28, 12);
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[_idle('a', '前台机')],
          errorMessage: null,
          onRetry: () {},
          usedAt: <String, DateTime>{
            'a': now.subtract(const Duration(minutes: 10)),
          },
          now: () => now,
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('上次使用 10 分钟前'), findsOneWidget);
  });
}

Widget _wrap(Widget child) {
  return MaterialApp(
    locale: const Locale('zh'),
    theme: rcTheme(Brightness.light),
    supportedLocales: AppLocalizations.supportedLocales,
    localizationsDelegates: const <LocalizationsDelegate<Object>>[
      AppLocalizations.delegate,
      GlobalMaterialLocalizations.delegate,
      GlobalWidgetsLocalizations.delegate,
      GlobalCupertinoLocalizations.delegate,
    ],
    home: child,
  );
}
