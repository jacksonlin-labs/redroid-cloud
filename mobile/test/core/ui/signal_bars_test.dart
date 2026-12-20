import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/ui/readouts.dart';

void main() {
  test('signal bars follow the delay table', () {
    expect(signalLitBars(50), 3);
    expect(signalLitBars(51), 2);
    expect(signalLitBars(150), 2);
    expect(signalLitBars(151), 1);
  });
}
