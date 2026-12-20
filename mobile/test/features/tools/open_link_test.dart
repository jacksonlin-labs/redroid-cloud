import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/tools/screenshot_share.dart';

void main() {
  test('a bare host opens over https; schemes other than http(s) do not', () {
    expect(normalizeLink(' example.com '), 'https://example.com');
    expect(isOpenableUrl(normalizeLink('example.com')), isTrue);
    expect(normalizeLink('http://intranet.local'), 'http://intranet.local');
    expect(isOpenableUrl(normalizeLink('javascript://alert(1)')), isFalse);
    expect(isOpenableUrl(normalizeLink('')), isFalse);
  });
}
