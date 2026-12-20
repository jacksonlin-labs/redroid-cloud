import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/session/soak_limits.dart';

void main() {
  test('rss growth at 50 MB passes and one byte over fails', () {
    expect(soakRssGrowthOk(1_000, 1_000 + soakRssGrowthLimitBytes), isTrue);
    expect(
      soakRssGrowthOk(1_000, 1_000 + soakRssGrowthLimitBytes + 1),
      isFalse,
    );
    expect(soakRssGrowthOk(8_000_000, 7_000_000), isTrue);
  });
}
