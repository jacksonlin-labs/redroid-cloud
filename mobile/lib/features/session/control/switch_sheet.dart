import 'package:flutter/material.dart';

import 'package:redroid_mobile/features/devices/device_card_model.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

List<DeviceRow> switchableDevices(List<DeviceRow> rows, String currentId) {
  return <DeviceRow>[
    for (final DeviceRow row in rows)
      if (row.id != currentId && availabilityOf(row) == DeviceAvailability.idle)
        row,
  ];
}

class SwitchDeviceSheet extends StatelessWidget {
  const SwitchDeviceSheet({
    required this.currentName,
    required this.devices,
    required this.onSwitch,
    super.key,
  });

  final String currentName;
  final List<DeviceRow> devices;
  final ValueChanged<String> onSwitch;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    return SafeArea(
      child: ListView(
        shrinkWrap: true,
        children: <Widget>[
          if (devices.isEmpty)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Text(l10n.switchEmpty),
            ),
          for (final DeviceRow row in devices)
            SizedBox(
              height: 64,
              child: ListTile(
                key: Key('switch-device-${row.id}'),
                title: Text(row.displayName),
                subtitle: Text(row.androidRelease ?? ''),
                onTap: () => _confirm(context, row),
              ),
            ),
        ],
      ),
    );
  }

  Future<void> _confirm(BuildContext context, DeviceRow row) async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool? accepted = await showDialog<bool>(
      context: context,
      builder: (BuildContext dialogContext) {
        return AlertDialog(
          content: Text(l10n.switchConfirm(currentName, row.displayName)),
          actions: <Widget>[
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: Text(l10n.moreCancel),
            ),
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: Text(l10n.deviceReleaseAndConnect),
            ),
          ],
        );
      },
    );
    if (accepted == true) onSwitch(row.id);
  }
}
