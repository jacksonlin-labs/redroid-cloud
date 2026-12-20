import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/core/ui/fields.dart';
import 'package:redroid_mobile/core/ui/filter_chip_bar.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';
import 'package:redroid_mobile/core/ui/readouts.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/core/ui/sheet.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';

void main() {
  final Map<String, Widget> samples = <String, Widget>{
    'primary_button': RcPrimaryButton(label: 'Connect', onPressed: () {}),
    'secondary_button': RcSecondaryButton(label: 'Add', onPressed: () {}),
    'danger_button': RcDangerTextButton(label: 'Release', onPressed: () {}),
    'card': const RcCard(child: Text('Device')),
    'status_pill': const StatusPill(label: 'Idle', tone: StatusTone.success),
    'filter_chips': FilterChipBar(
      chips: <RcChip>[
        RcChip(label: 'All', count: 3, selected: true, onTap: () {}),
        RcChip(label: 'Idle', count: 1, selected: false, onTap: () {}),
      ],
    ),
    'search_field': SearchField(hint: 'Search', onChanged: (_) {}),
    'section_header': const SectionHeader(text: 'Security'),
    'list_tile': ListTileRow(title: 'Language', value: 'English', onTap: _noop),
    'empty_state': EmptyState(
      icon: Icons.phone_android,
      title: 'Empty',
      body: 'Nothing here yet',
      actionLabel: 'Retry',
      onAction: _noop,
    ),
    'error_state': ErrorState(
      icon: Icons.error_outline,
      title: 'Failed',
      body: 'Try again',
      actionLabel: 'Retry',
      onAction: _noop,
    ),
    'restricted_state': RestrictedState(
      icon: Icons.lock_outline,
      title: 'Restricted',
      body: 'No permission',
      actionLabel: 'Back',
      onAction: _noop,
    ),
    'skeleton': const SkeletonCard(),
    'sheet': const RcSheet(title: 'Tools', child: Text('Body')),
    'toast': const RcToast(message: 'Saved', success: true),
    'confirm': const ConfirmDialog(
      title: 'Release',
      body: 'Others can use this device.',
      confirmLabel: 'Release',
      cancelLabel: 'Cancel',
    ),
    'fingerprint': const FingerprintGrid(
      hex: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    ),
    'signal_bars': const SignalBars(milliseconds: 40),
  };

  for (final Brightness brightness in <Brightness>[
    Brightness.light,
    Brightness.dark,
  ]) {
    for (final MapEntry<String, Widget> sample in samples.entries) {
      testWidgets('${sample.key} ${brightness.name}', (
        WidgetTester tester,
      ) async {
        RcFeedback.hapticsEnabled = false;
        addTearDown(() => RcFeedback.hapticsEnabled = true);
        await tester.pumpWidget(
          MaterialApp(
            theme: rcTheme(brightness),
            debugShowCheckedModeBanner: false,
            home: Scaffold(
              body: Center(
                child: RepaintBoundary(
                  key: const Key('golden'),
                  child: SizedBox(width: 360, height: 420, child: sample.value),
                ),
              ),
            ),
          ),
        );
        await expectLater(
          find.byKey(const Key('golden')),
          matchesGoldenFile('goldens/${sample.key}_${brightness.name}.png'),
        );
      });
    }
  }
}

void _noop() {}
