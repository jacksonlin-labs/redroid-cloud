import 'dart:io';

import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/features/devices/device_card_model.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// 02 §5.7 status wording, shared by the list, the grid and the detail page.
String deviceStatusLabel(
  AppLocalizations l10n,
  DeviceAvailability availability,
  String? occupant,
) {
  return switch (availability) {
    DeviceAvailability.idle => l10n.deviceIdle,
    DeviceAvailability.mine => l10n.deviceSelfHere,
    DeviceAvailability.mineElsewhere => l10n.deviceSelfElsewhere,
    DeviceAvailability.busy =>
      occupant == null || occupant.isEmpty
          ? l10n.deviceOccupiedUnknown
          : l10n.detailInUse(occupant),
    DeviceAvailability.stopped => l10n.deviceStopped,
    DeviceAvailability.offline => l10n.filterOffline,
  };
}

StatusTone deviceStatusTone(DeviceAvailability availability) {
  return switch (availability) {
    DeviceAvailability.idle => StatusTone.success,
    DeviceAvailability.mine => StatusTone.info,
    DeviceAvailability.mineElsewhere ||
    DeviceAvailability.busy => StatusTone.warning,
    DeviceAvailability.stopped ||
    DeviceAvailability.offline => StatusTone.neutral,
  };
}

Color deviceStatusDot(RcPalette palette, DeviceAvailability availability) {
  return switch (deviceStatusTone(availability)) {
    StatusTone.success => palette.success,
    StatusTone.info => palette.primary,
    StatusTone.warning => palette.warning,
    StatusTone.danger => palette.danger,
    StatusTone.neutral => palette.neutralDot,
  };
}

/// `Android 14 · API 34 · <group name>`.
String deviceSpecLine(DeviceRow row) {
  final String? release = row.androidRelease;
  return <String>[
    if (release != null && release.isNotEmpty) 'Android $release',
    if (row.apiLevel != null) 'API ${row.apiLevel}',
    ...row.groupNames,
  ].join(' · ');
}

/// The last frame this App saw of a device, cropped 9:16. Without one: a
/// muted tile with an Android glyph. Stopped devices are greyed out.
class DeviceThumb extends StatelessWidget {
  const DeviceThumb({
    required this.path,
    this.width,
    this.height,
    this.radius = RcRadius.md,
    this.dim = false,
    super.key,
  });

  final String? path;
  final double? width;
  final double? height;
  final double radius;
  final bool dim;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final String? file = path;
    Widget child = file == null
        ? ColoredBox(
            color: palette.surfaceMuted,
            child: Center(
              child: Icon(Icons.android, size: 28, color: palette.textTertiary),
            ),
          )
        : Image.file(
            File(file),
            fit: BoxFit.cover,
            alignment: Alignment.topCenter,
            gaplessPlayback: true,
            errorBuilder: (
              BuildContext context,
              Object error,
              StackTrace? stack,
            ) => ColoredBox(color: palette.surfaceMuted),
          );
    if (dim) {
      child = Opacity(
        opacity: 0.5,
        child: ColorFiltered(
          colorFilter: const ColorFilter.matrix(_greyscale),
          child: child,
        ),
      );
    }
    return SizedBox(
      width: width,
      height: height,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(radius),
        child: child,
      ),
    );
  }
}

const List<double> _greyscale = <double>[
  0.2126, 0.7152, 0.0722, 0, 0, //
  0.2126, 0.7152, 0.0722, 0, 0, //
  0.2126, 0.7152, 0.0722, 0, 0, //
  0, 0, 0, 1, 0,
];
