import 'dart:convert';

Map<String, Object?> jsonMap(Object? value) {
  if (value is Map<String, Object?>) return value;
  if (value is Map) {
    final Map<Object?, Object?> raw = Map<Object?, Object?>.from(value);
    final Map<String, Object?> result = <String, Object?>{};
    for (final MapEntry<Object?, Object?> entry in raw.entries) {
      final Object? key = entry.key;
      if (key is! String) {
        throw const FormatException('expected string key');
      }
      result[key] = entry.value;
    }
    return result;
  }
  throw const FormatException('expected json object');
}

List<Object?> jsonList(Object? value) {
  if (value is! List<Object?>) {
    if (value is List) return List<Object?>.from(value);
    throw const FormatException('expected json list');
  }
  return value;
}

Object? decodeJson(String body) {
  if (body.isEmpty) return null;
  return jsonDecode(body) as Object?;
}

String requiredString(Map<String, Object?> json, String key) {
  final Object? value = json[key];
  if (value is! String || value.isEmpty) {
    throw FormatException('missing $key');
  }
  return value;
}

String? optionalString(Map<String, Object?> json, String key) {
  final Object? value = json[key];
  if (value == null) return null;
  if (value is! String) throw FormatException('bad $key');
  return value;
}

bool? optionalBool(Map<String, Object?> json, String key) {
  final Object? value = json[key];
  if (value == null) return null;
  if (value is! bool) throw FormatException('bad $key');
  return value;
}
