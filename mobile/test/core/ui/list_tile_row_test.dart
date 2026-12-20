import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/core/ui/rows.dart';

void main() {
  testWidgets('every chevron lines up on the right edge', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: rcTheme(Brightness.light),
        home: Scaffold(
          body: RcGroupCard(
            children: <Widget>[
              ListTileRow(
                key: const Key('plain'),
                leading: const Icon(Icons.lock_outline),
                title: 'Change password',
                onTap: () {},
              ),
              ListTileRow(
                key: const Key('short-value'),
                leading: const Icon(Icons.hd_outlined),
                title: 'Default quality',
                value: 'Auto',
                onTap: () {},
              ),
              ListTileRow(
                key: const Key('long-value'),
                leading: const Icon(Icons.language),
                title: 'Language',
                value: 'Follow the system language setting',
                onTap: () {},
              ),
            ],
          ),
        ),
      ),
    );

    double chevronRight(String key) => tester
        .getTopRight(
          find.descendant(
            of: find.byKey(Key(key)),
            matching: find.byIcon(Icons.chevron_right),
          ),
        )
        .dx;

    final double edge = chevronRight('plain');
    expect(chevronRight('short-value'), edge);
    expect(chevronRight('long-value'), edge);
    // The value sits against the chevron, not after the title.
    final double valueRight = tester.getTopRight(find.text('Auto')).dx;
    expect(edge - valueRight, lessThan(32));
  });
}
