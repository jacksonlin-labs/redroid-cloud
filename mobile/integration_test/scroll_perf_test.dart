// 00 §7: the device list with 200 phones scrolls without dropped frames
// (P90 frame time ≤ 16 ms). Needs profile mode and flutter drive, which
// records the timeline:
//
//   flutter drive --profile --driver=test_driver/integration_test.dart \
//     --target=integration_test/scroll_perf_test.dart -d <device id>
//
// The summaries land in build/integration_response_data.json under
// `cards` and `grid`. No server or sign-in is needed: the list is fed 200
// rows, each with its own thumbnail file, the way DevicesPage feeds it.
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

const int phones = 200;

void main() {
  final IntegrationTestWidgetsFlutterBinding binding =
      IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  late Map<String, String> thumbs;
  final List<DeviceRow> rows = <DeviceRow>[
    for (int index = 0; index < phones; index++)
      DeviceRow(
        id: 'id-$index',
        displayName: 'QA-${index.toString().padLeft(3, '0')}',
        tone: DeviceTone.values[index % DeviceTone.values.length],
        showLock: index % 7 == 0,
        showChevron: true,
        promptReleaseElsewhere: false,
        androidRelease: index.isEven ? '14' : '13',
        occupant: index % 7 == 0 ? 'bob' : null,
      ),
  ];

  setUpAll(() async {
    thumbs = await _writeThumbnails();
  });

  for (final DeviceView view in DeviceView.values) {
    testWidgets('200 phones scroll, ${view.name}', (WidgetTester tester) async {
      await tester.pumpWidget(_wrap(rows, thumbs, view));
      await tester.pumpAndSettle();
      final Finder list = find.byType(CustomScrollView);
      await binding.watchPerformance(() async {
        for (int pass = 0; pass < 3; pass++) {
          await tester.fling(list, const Offset(0, -2500), 3000);
          await tester.pumpAndSettle();
        }
        for (int pass = 0; pass < 3; pass++) {
          await tester.fling(list, const Offset(0, 2500), 3000);
          await tester.pumpAndSettle();
        }
      }, reportKey: view.name);
    });
  }
}

/// One small JPEG-sized PNG per phone, like the thumbnail store keeps
/// (01 §5.7: one frame per device, decoded from disk while scrolling).
Future<Map<String, String>> _writeThumbnails() async {
  final Directory dir = await Directory.systemTemp.createTemp('thumbs');
  final Map<String, String> paths = <String, String>{};
  for (int index = 0; index < phones; index++) {
    final ui.PictureRecorder recorder = ui.PictureRecorder();
    final Canvas canvas = Canvas(recorder);
    canvas.drawRect(
      const Rect.fromLTWH(0, 0, 216, 468),
      Paint()
        ..color = HSVColor.fromAHSV(1, (index * 37) % 360, 0.5, 0.8).toColor(),
    );
    canvas.drawCircle(
      Offset(40 + (index % 5) * 30, 100 + (index % 9) * 30),
      36,
      Paint()..color = const Color(0xFFFFFFFF),
    );
    final ui.Image image = await recorder.endRecording().toImage(216, 468);
    final ByteData? png = await image.toByteData(
      format: ui.ImageByteFormat.png,
    );
    image.dispose();
    final File file = File('${dir.path}/id-$index.png');
    await file.writeAsBytes(png!.buffer.asUint8List());
    paths['id-$index'] = file.path;
  }
  return paths;
}

Widget _wrap(
  List<DeviceRow> rows,
  Map<String, String> thumbs,
  DeviceView view,
) {
  return ProviderScope(
    child: MaterialApp(
      locale: const Locale('zh'),
      theme: rcTheme(Brightness.light),
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const <LocalizationsDelegate<Object>>[
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      home: DevicesBody(
        rows: rows,
        errorMessage: null,
        onRetry: () {},
        view: view,
        thumbs: thumbs,
      ),
    ),
  );
}
