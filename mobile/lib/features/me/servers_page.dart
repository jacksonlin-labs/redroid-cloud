import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/security/app_lock.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class ServersPage extends ConsumerStatefulWidget {
  const ServersPage({super.key});

  @override
  ConsumerState<ServersPage> createState() => _ServersPageState();
}

class _ServersPageState extends ConsumerState<ServersPage> {
  List<ServerProfile> _profiles = const <ServerProfile>[];
  String? _activeId;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  Future<void> _reload() async {
    final ProfileRepository repository = ProfileRepository(
      ref.read(secureStoreProvider),
    );
    final List<ServerProfile> profiles = await repository.load();
    final ServerProfile? active = await repository.active();
    if (!mounted) return;
    setState(() {
      _profiles = profiles;
      _activeId = active?.id;
    });
  }

  Future<void> _switch(ServerProfile profile) async {
    await ProfileRepository(ref.read(secureStoreProvider))
        .setActive(profile.id);
    ref.read(activeProfileIdProvider.notifier).select(profile.id);
    if (await lockEnabled(
      store: ref.read(secureStoreProvider),
      profileId: ref.read(activeProfileIdProvider),
      policy: ref.read(mobilePolicyProvider),
    )) {
      ref.read(appLockProvider.notifier).lock();
    }
    if (!mounted) return;
    context.go('/devices');
  }

  Future<void> _delete(ServerProfile profile) async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    if (profile.id == _activeId) {
      showRcToast(context, l10n.meDeleteServer, success: false);
      return;
    }
    await ProfileRepository(ref.read(secureStoreProvider))
        .deleteProfile(profile.id);
    await _reload();
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    return Scaffold(
      key: const Key('route-servers'),
      appBar: AppBar(title: Text(l10n.meServers)),
      body: ListView(
        children: <Widget>[
          for (final ServerProfile profile in _profiles)
            Dismissible(
              key: ValueKey<String>(profile.id),
              direction: DismissDirection.endToStart,
              confirmDismiss: (DismissDirection direction) async {
                if (profile.id == _activeId) {
                  showRcToast(context, l10n.meDeleteServer, success: false);
                  return false;
                }
                return true;
              },
              onDismissed: (DismissDirection direction) {
                _delete(profile);
              },
              child: ListTile(
                title: Text(profile.displayName),
                subtitle: Text(profile.origin.toString()),
                trailing: profile.id == _activeId
                    ? Icon(Icons.check, color: RcPalette.of(context).primary)
                    : null,
                onTap: () => _switch(profile),
              ),
            ),
          ListTile(
            leading: const Icon(Icons.add),
            title: Text(l10n.meAddServer),
            onTap: () => context.push('/add-server'),
          ),
        ],
      ),
    );
  }
}
