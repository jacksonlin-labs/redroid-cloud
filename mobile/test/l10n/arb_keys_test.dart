import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('Chinese and English arb files use the same keys', () {
    final Set<String> zh = _keys('lib/l10n/app_zh.arb');
    final Set<String> en = _keys('lib/l10n/app_en.arb');
    expect(zh, en);
  });
}

Set<String> _keys(String path) {
  final Object? decoded = jsonDecode(File(path).readAsStringSync());
  final Map<String, Object?> root = decoded! as Map<String, Object?>;
  return <String>{
    for (final String key in root.keys)
      if (!key.startsWith('@')) key,
  };
}
