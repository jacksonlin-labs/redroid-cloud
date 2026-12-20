import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  test('session end reasons read as messages, not as an unknown error', () {
    // LAN: releasing a device showed "出错了（released），请重试".
    for (final String reason in <String>[
      'released',
      'hold-expired',
      'reconnect-exhausted',
      'SCRCPY_EXITED',
      'BACKPRESSURE_LIMIT',
      'GATEWAY_SHUTDOWN',
    ]) {
      final String message = messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        reason,
      );
      expect(message, isNot(contains('出错了')), reason: reason);
      expect(message, isNot(contains(reason)), reason: reason);
    }
  });
}
