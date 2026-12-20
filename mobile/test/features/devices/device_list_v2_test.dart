import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/core/theme/app_theme.dart';

import 'package:redroid_mobile/features/devices/device_card_model.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  test('maps the six availability states', () {
    expect(
      availabilityOf(
        _classify(_instance(), sessions: const <ControlSessionSnapshot>[]),
      ),
      DeviceAvailability.idle,
    );
    expect(
      availabilityOf(
        _classify(
          _instance(),
          sessions: const <ControlSessionSnapshot>[
            ControlSessionSnapshot(
              id: 'local',
              userId: 'self',
              instanceId: 'ins',
              status: 'active',
            ),
          ],
          localControlSessionId: 'local',
        ),
      ),
      DeviceAvailability.mine,
    );
    expect(
      availabilityOf(
        _classify(
          _instance(),
          sessions: const <ControlSessionSnapshot>[
            ControlSessionSnapshot(
              id: 'other',
              userId: 'self',
              instanceId: 'ins',
              status: 'active',
            ),
          ],
        ),
      ),
      DeviceAvailability.mineElsewhere,
    );
    expect(
      availabilityOf(
        _classify(
          _instance(using: true, owner: 'bob'),
          sessions: const <ControlSessionSnapshot>[],
        ),
      ),
      DeviceAvailability.busy,
    );
    expect(
      availabilityOf(
        _classify(
          _instance(desired: 'stopped'),
          sessions: const <ControlSessionSnapshot>[],
        ),
      ),
      DeviceAvailability.stopped,
    );
    expect(
      availabilityOf(
        _classify(
          _instance(present: false),
          sessions: const <ControlSessionSnapshot>[],
        ),
      ),
      DeviceAvailability.offline,
    );
  });

  test('counts filters and pins the saved phones first', () {
    final List<DeviceRow> rows = <DeviceRow>[
      _row('a', DeviceTone.idle),
      _row('b', DeviceTone.occupied, lock: true),
      _row('c', DeviceTone.stopped),
    ];
    final Map<DeviceAvailability, int> counts = availabilityCounts(rows);
    expect(counts[DeviceAvailability.idle], 1);
    expect(counts[DeviceAvailability.busy], 1);
    expect(counts[DeviceAvailability.stopped], 1);
    final List<DeviceRow> ordered = orderPinned(rows, <String>{'c'});
    expect(ordered.first.id, 'c');
    expect(
      filterDevices(
        rows: rows,
        query: '',
        aliases: const <String, String>{},
        availability: DeviceAvailability.idle,
      ).single.id,
      'a',
    );
    expect(pinsStorageKey('p1'), 'devices.pins.p1');
    expect(aliasStorageKey('p1'), 'devices.alias.p1');
  });

  testWidgets('a filter with no matches shows the empty filter state', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[_row('a', DeviceTone.idle, name: '前台机')],
          errorMessage: null,
          onRetry: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('全部 1'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '不存在');
    await tester.pump();
    expect(find.text('没有符合条件的设备'), findsOneWidget);
    expect(find.text('前台机'), findsNothing);
  });

  testWidgets('two hundred phones scroll without throwing', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _wrap(
        DevicesBody(
          rows: <DeviceRow>[
            for (int index = 0; index < 200; index++)
              _row('id-$index', DeviceTone.idle, name: 'phone-$index'),
          ],
          errorMessage: null,
          onRetry: () {},
        ),
      ),
    );
    await tester.pump();
    await tester.drag(find.byType(CustomScrollView), const Offset(0, -4000));
    await tester.pump();
    expect(tester.takeException(), isNull);
  });
}

DeviceRow _classify(
  InstanceSnapshot instance, {
  required List<ControlSessionSnapshot> sessions,
  String? localControlSessionId,
}) {
  return classifyDevice(
    instance: instance,
    sessions: sessions,
    selfUserId: 'self',
    localControlSessionId: localControlSessionId,
  );
}

InstanceSnapshot _instance({
  String desired = 'running',
  bool? present = true,
  bool? using = false,
  String? owner,
}) {
  return InstanceSnapshot(
    id: 'ins',
    displayName: 'phone',
    androidRelease: '14',
    desired: desired,
    observed: 'available',
    publication: 'published',
    stfPresent: present,
    stfReady: true,
    stfUsing: using,
    ownerLabel: owner,
    activeControlSessionId: null,
  );
}

DeviceRow _row(String id, DeviceTone tone, {bool lock = false, String? name}) {
  return DeviceRow(
    id: id,
    displayName: name ?? id,
    tone: tone,
    showLock: lock,
    showChevron: !lock && tone != DeviceTone.stopped,
    promptReleaseElsewhere: false,
    androidRelease: '14',
    occupant: lock ? 'bob' : null,
  );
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
