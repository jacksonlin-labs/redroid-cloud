import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/features/auth/device_name.dart';

void main() {
  test('trims the device name and cuts it to 64 characters', () {
    expect(truncateDeviceName('  Pixel 8  '), 'Pixel 8');
    expect(truncateDeviceName('a' * 65), 'a' * 64);
    expect(truncateDeviceName('   '), '');
  });
}
