import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/core/theme/brand_theme.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class BrandLockup extends ConsumerWidget {
  const BrandLockup({
    this.mark,
    this.titleStyle,
    this.iconSize = 48,
    this.gap = 12,
    super.key,
  });

  final Widget? mark;
  final TextStyle? titleStyle;
  final double iconSize;
  final double gap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final MobileConfig? config = ref.watch(mobileConfigProvider).asData?.value;
    final BrandTheme brand = BrandTheme.fromConfig(config?.branding);
    final Uint8List? logo = decodeBrandLogo(brand.logoPngBase64);
    final String name = config?.branding == null
        ? l10n.appTitle
        : brand.productName;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: <Widget>[
        if (logo != null)
          Image.memory(
            logo,
            key: const Key('brand-logo'),
            width: iconSize,
            height: iconSize,
            gaplessPlayback: true,
          )
        else
          mark ?? Icon(Icons.phone_android, size: iconSize),
        SizedBox(height: gap),
        Text(name, textAlign: TextAlign.center, style: titleStyle),
      ],
    );
  }
}

Uint8List? decodeBrandLogo(String? raw) {
  if (raw == null || raw.isEmpty) return null;
  try {
    final Uint8List bytes = base64Decode(raw);
    if (bytes.isEmpty) return null;
    return bytes;
  } on FormatException {
    return null;
  }
}
