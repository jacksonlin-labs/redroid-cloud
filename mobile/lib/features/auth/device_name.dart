import 'package:flutter/widgets.dart';

String truncateDeviceName(String raw) {
  final String trimmed = raw.trim();
  if (trimmed.characters.length <= 64) return trimmed;
  return trimmed.characters.take(64).string;
}
