import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';
import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/inbox/inbox_model.dart';
import 'package:redroid_mobile/features/inbox/inbox_poll.dart';
import 'package:redroid_mobile/features/inbox/inbox_repository.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

final Provider<Capabilities> capabilitiesProvider = Provider<Capabilities>((
  Ref ref,
) {
  final MobileConfig config =
      ref.watch(mobileConfigProvider).asData?.value ?? MobileConfig.fallback;
  final SessionScopes session =
      ref.watch(sessionPermissionsProvider).asData?.value ??
      const SessionScopes();
  return Capabilities(
    apiVersion: config.apiVersion,
    features: config.features,
    scopes: session.granted,
    // The account's permissions as far as the App can know them: what the
    // token grants plus what the platform says it is missing.
    userPermissions: <String>{...session.granted, ...session.missing},
    controlCapabilities: config.controlCapabilities,
    compatibleMode: config.compatibleMode,
  );
});

class AppShell extends ConsumerWidget {
  const AppShell({required this.navigationShell, super.key});

  final StatefulNavigationShell navigationShell;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final Capabilities caps = ref.watch(capabilitiesProvider);
    final List<_Tab> tabs = <_Tab>[
      _Tab(0, l10n.tabDevices, Icons.phone_android),
      if (caps.showTasksTab) _Tab(1, l10n.tabTasks, Icons.playlist_play),
      _Tab(2, l10n.tabInbox, Icons.inbox_outlined),
      _Tab(3, l10n.tabMe, Icons.person_outline),
    ];
    final int selected = tabs.indexWhere(
      (_Tab tab) => tab.branch == navigationShell.currentIndex,
    );
    final int unread = ref.watch(inboxBadgeProvider);
    return _InboxSync(
      child: Scaffold(
        body: navigationShell,
        bottomNavigationBar: NavigationBar(
          selectedIndex: selected < 0 ? 0 : selected,
          onDestinationSelected: (int index) {
            navigationShell.goBranch(
              tabs[index].branch,
              initialLocation: index == selected,
            );
          },
          destinations: <NavigationDestination>[
            for (final _Tab tab in tabs)
              NavigationDestination(
                icon: tab.branch == 2 && unread > 0
                    ? Badge(
                        label: Text(inboxBadgeLabel(unread)),
                        child: Icon(tab.icon),
                      )
                    : Icon(tab.icon),
                label: tab.label,
              ),
          ],
        ),
      ),
    );
  }
}

class _InboxSync extends ConsumerStatefulWidget {
  const _InboxSync({required this.child});

  final Widget child;

  @override
  ConsumerState<_InboxSync> createState() => _InboxSyncState();
}

class _InboxSyncState extends ConsumerState<_InboxSync>
    with WidgetsBindingObserver {
  bool _active = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final bool next = state == AppLifecycleState.resumed;
    if (next == _active) return;
    setState(() => _active = next);
  }

  Future<void> _refresh() async {
    final List<InboxItem> items;
    try {
      items = await ref.read(inboxRepositoryProvider).list();
    } on SessionLostException {
      return;
    }
    final String profileId = prefProfileId(
      ref.read(sessionClientProvider).credentials.profileId,
    );
    final String? raw = await ref
        .read(secureStoreProvider)
        .read(inboxCursorKey(profileId));
    final DateTime? seen = raw == null ? null : DateTime.tryParse(raw);
    ref.read(inboxBadgeProvider.notifier).setCount(unreadCount(items, seen));
  }

  @override
  Widget build(BuildContext context) {
    return InboxPoll(
      active: _active,
      onTick: () => unawaited(_refresh()),
      child: widget.child,
    );
  }
}

class _Tab {
  const _Tab(this.branch, this.label, this.icon);

  final int branch;
  final String label;
  final IconData icon;
}

class ShellPlaceholder extends StatelessWidget {
  const ShellPlaceholder({
    required this.title,
    required this.body,
    this.banner,
    super.key,
  });

  final String title;
  final String body;
  final String? banner;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: Column(
        children: <Widget>[
          if (banner != null)
            MaterialBanner(
              content: Text(banner!),
              actions: <Widget>[
                TextButton(onPressed: () {}, child: Text(l10n.devicesRetry)),
              ],
            ),
          Expanded(
            child: EmptyState(
              icon: Icons.hourglass_empty,
              title: title,
              body: body,
              actionLabel: l10n.devicesRetry,
              onAction: () {},
            ),
          ),
        ],
      ),
    );
  }
}
