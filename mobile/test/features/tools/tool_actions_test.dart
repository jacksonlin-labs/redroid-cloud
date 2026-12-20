import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';

import 'package:redroid_mobile/features/tools/clipboard_log.dart';
import 'package:redroid_mobile/features/tools/screenshot_share.dart';
import 'package:redroid_mobile/features/tools/tool_sheets.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  test('a screenshot is the captured frame and nothing else', () async {
    final Uint8List frame = Uint8List.fromList(<int>[1, 2, 3, 4]);
    Uint8List? shared;
    final Uint8List? result = await shareCapturedFrame(
      capture: () async => frame,
      share: (Uint8List bytes) async {
        shared = bytes;
      },
    );
    expect(result, frame);
    expect(shared, frame);
    expect(
      await shareCapturedFrame(
        capture: () async => null,
        share: (Uint8List bytes) async => fail('empty frames are not shared'),
      ),
      isNull,
    );
  });

  test('the clipboard keeps the newest ten items', () {
    final ClipboardLog log = ClipboardLog();
    for (int i = 0; i < 11; i++) {
      log.add('item-$i');
    }
    expect(log.items, hasLength(10));
    expect(log.items.first, 'item-10');
    expect(log.items.contains('item-0'), isFalse);
  });

  test('only http and https links can be opened', () {
    expect(isOpenableUrl('https://example.com'), isTrue);
    expect(isOpenableUrl('http://example.com/a'), isTrue);
    expect(isOpenableUrl('javascript:alert(1)'), isFalse);
    expect(isOpenableUrl('not a url'), isFalse);
  });

  testWidgets('reboot asks before it sends', (WidgetTester tester) async {
    bool accepted = false;
    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) {
            return TextButton(
              onPressed: () async {
                accepted = await confirmReboot(context);
              },
              child: const Text('go'),
            );
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('go'));
    await tester.pumpAndSettle();
    expect(find.text('重启这台云手机？'), findsOneWidget);
    await tester.tap(find.byKey(const Key('reboot-confirm')));
    await tester.pumpAndSettle();
    expect(accepted, isTrue);
  });

  testWidgets('the link sheet refuses a non-http url', (
    WidgetTester tester,
  ) async {
    String? opened;
    await tester.pumpWidget(
      _app(OpenLinkSheet(onOpen: (String url) => opened = url)),
    );
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('open-link-field')),
      'file://x',
    );
    await tester.pump();
    expect(
      tester
          .widget<FilledButton>(find.byKey(const Key('open-link-submit')))
          .onPressed,
      isNull,
    );
    await tester.enterText(
      find.byKey(const Key('open-link-field')),
      'https://example.com',
    );
    await tester.pump();
    await tester.tap(find.byKey(const Key('open-link-submit')));
    expect(opened, 'https://example.com');
  });
}

Widget _app(Widget home) {
  return MaterialApp(
    theme: rcTheme(Brightness.light),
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
