import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/core/config.dart';

void main() {
  test('default platform address is an https origin', () {
    expect(
      requireHttpsBase(defaultPlatformBaseUrl).toString(),
      defaultPlatformBaseUrl,
    );
  });

  test('accepts an https origin and strips a trailing slash', () {
    expect(
      requireHttpsBase(' https://192.168.10.144/ ').toString(),
      'https://192.168.10.144',
    );
    expect(
      requireHttpsBase('https://platform.example:8443').toString(),
      'https://platform.example:8443',
    );
  });

  test('rejects a platform address that is not https', () {
    final String insecureLan = <String>['http', '://192.168.10.144'].join();
    expect(() => requireHttpsBase(insecureLan), throwsFormatException);
    expect(() => requireHttpsBase('192.168.10.144'), throwsFormatException);
    expect(
      () => requireHttpsBase('https://192.168.10.144/api'),
      throwsFormatException,
    );
  });
}
