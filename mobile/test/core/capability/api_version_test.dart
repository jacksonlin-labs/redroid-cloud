import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/capability/api_version.dart';

void main() {
  test('a missing config endpoint is compatibility mode', () {
    final caps = negotiateApi(statusCode: 404, body: const <String, Object?>{});
    expect(caps.apiVersion, 1);
    expect(caps.compatibleMode, isTrue);
    expect(caps.tools, isFalse);
  });

  test('api version 2 enables the features the platform lists', () {
    final caps = negotiateApi(
      statusCode: 200,
      body: const <String, Object?>{
        'apiVersion': 2,
        'license': <String, Object?>{
          'features': <String>['mobile.tools'],
        },
      },
    );
    expect(caps.apiVersion, 2);
    expect(caps.compatibleMode, isFalse);
    expect(caps.tools, isTrue);
  });

  test('a newer api version keeps known fields and ignores the rest', () {
    final caps = negotiateApi(
      statusCode: 200,
      body: const <String, Object?>{
        'apiVersion': 3,
        'license': <String, Object?>{
          'features': <String>['mobile.tools'],
        },
        'futureThing': <String, Object?>{'enabled': true},
      },
    );
    expect(caps.apiVersion, 3);
    expect(caps.compatibleMode, isFalse);
    expect(caps.tools, isTrue);
  });

  test(
    'control capabilities come from the config, absent on older platforms',
    () {
      final caps = negotiateApi(
        statusCode: 200,
        body: const <String, Object?>{
          'data': <String, Object?>{
            'apiVersion': 2,
            'controlCapabilities': <Object?>['apps.list', 'apps.clear-data', 7],
          },
        },
      );
      expect(caps.controlCapabilities, <String>{
        'apps.list',
        'apps.clear-data',
      });
      final older = negotiateApi(
        statusCode: 200,
        body: const <String, Object?>{'apiVersion': 2},
      );
      expect(older.controlCapabilities, isEmpty);
    },
  );
}
