import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/brand_theme.dart';

ThemeData rcTheme(
  Brightness brightness, {
  BrandTheme brand = BrandTheme.fallback,
}) {
  return brand.theme(brightness);
}
