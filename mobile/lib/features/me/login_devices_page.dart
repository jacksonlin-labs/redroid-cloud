import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/features/me/login_devices_repository.dart';
import 'package:redroid_mobile/features/me/mobile_device.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class LoginDevicesPage extends ConsumerWidget {
  const LoginDevicesPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final AsyncValue<List<MobileDevice>> devices = ref.watch(
      loginDevicesControllerProvider,
    );
    return Scaffold(
      key: const Key('route-devices'),
      appBar: AppBar(title: Text(l10n.meLoginDevices)),
      body: devices.when(
        loading: () => const SizedBox.shrink(),
        error: (Object error, StackTrace stack) => Center(
          child: TextButton(
            onPressed: () => ref.invalidate(loginDevicesControllerProvider),
            child: Text(l10n.devicesRetry),
          ),
        ),
        data: (List<MobileDevice> rows) {
          if (rows.isEmpty) {
            return Center(child: Text(l10n.meNoDevices));
          }
          return ListView(
            children: <Widget>[
              for (final MobileDevice device in rows)
                ListTile(
                  title: Text(device.deviceName),
                  subtitle: Text(device.platform),
                  trailing: device.current
                      ? Text(l10n.meThisDevice)
                      : TextButton(
                          onPressed: () {
                            ref
                                .read(loginDevicesControllerProvider.notifier)
                                .revoke(device.tokenId);
                          },
                          child: Text(
                            l10n.meRevoke,
                            style: TextStyle(
                              color: RcPalette.of(context).danger,
                            ),
                          ),
                        ),
                ),
            ],
          );
        },
      ),
    );
  }
}
