import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/core/diagnostics/startup_mark.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/prefs/profile_prefs.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/core/theme/brand_theme.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/fields.dart';
import 'package:redroid_mobile/core/ui/filter_chip_bar.dart';
import 'package:redroid_mobile/core/ui/page_header.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/core/ui/sheet.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/core/ui/time_text.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/device_card_model.dart';
import 'package:redroid_mobile/features/devices/device_presentation.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_controller.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_capture.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_store.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/shell/app_shell.dart';
import 'package:redroid_mobile/features/shell/relogin_banner.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

enum DeviceView { cards, grid }

class DevicesPage extends ConsumerStatefulWidget {
  const DevicesPage({super.key});

  @override
  ConsumerState<DevicesPage> createState() => _DevicesPageState();
}

class _DevicesPageState extends ConsumerState<DevicesPage>
    with WidgetsBindingObserver {
  Set<String> _pins = <String>{};
  Map<String, String> _aliases = <String, String>{};
  List<DeviceGroup> _groups = const <DeviceGroup>[];
  Map<String, String> _thumbs = const <String, String>{};
  Map<String, DateTime> _usedAt = const <String, DateTime>{};
  ServerProfile? _profile;
  int _profileCount = 1;
  DeviceView _view = DeviceView.cards;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    Future<void>(() async {
      await _loadProfile();
      await _loadMarks();
      await _loadView();
      await _loadGroups();
      await _loadThumbs();
    });
  }

  String get _profileId => prefProfileId(ref.read(activeProfileIdProvider));

  Future<void> _loadProfile() async {
    final ProfileRepository profiles = ProfileRepository(
      ref.read(secureStoreProvider),
    );
    final ServerProfile? active = await profiles.active();
    final int count = (await profiles.load()).length;
    if (!mounted) return;
    if (active != null) {
      ref.read(activeProfileIdProvider.notifier).select(active.id);
    }
    setState(() {
      _profile = active;
      _profileCount = count;
    });
  }

  Future<void> _loadMarks() async {
    final DeviceMarks marks = DeviceMarks(ref.read(secureStoreProvider));
    final String id = _profileId;
    final Set<String> pins = await marks.readPins(id);
    final Map<String, String> aliases = await marks.readAliases(id);
    if (!mounted) return;
    setState(() {
      _pins = pins;
      _aliases = aliases;
    });
  }

  Future<void> _loadView() async {
    final String? raw = await ProfilePrefs(ref.read(secureStoreProvider))
        .read(_profileId, 'deviceView');
    if (!mounted) return;
    setState(() {
      _view = raw == DeviceView.grid.name ? DeviceView.grid : DeviceView.cards;
    });
  }

  Future<void> _setView(DeviceView view) async {
    setState(() => _view = view);
    await ProfilePrefs(ref.read(secureStoreProvider))
        .write(_profileId, 'deviceView', view.name);
  }

  Future<void> _loadThumbs() async {
    final ThumbnailStore? store = await openThumbnailStore();
    if (store == null || !mounted) return;
    final Map<String, String> thumbs = store.pathsFor(_profileId);
    final Map<String, DateTime> usedAt = store.capturedAtFor(_profileId);
    if (!mounted) return;
    setState(() {
      _thumbs = thumbs;
      _usedAt = usedAt;
    });
  }

  Future<void> _loadGroups() async {
    try {
      final List<DeviceGroup> groups = await ref
          .read(devicesRepositoryProvider)
          .loadGroups();
      if (!mounted) return;
      setState(() => _groups = groups);
    } on ApiCallException {
      return;
    } on SessionLostException {
      return;
    }
  }

  Future<void> _togglePin(String id) async {
    final Set<String> next = Set<String>.of(_pins);
    if (!next.add(id)) next.remove(id);
    setState(() => _pins = next);
    await DeviceMarks(ref.read(secureStoreProvider))
        .writePins(_profileId, next);
  }

  Future<void> _rename(String id, String alias) async {
    final Map<String, String> next = Map<String, String>.of(_aliases);
    if (alias.trim().isEmpty) {
      next.remove(id);
    } else {
      next[id] = alias.trim();
    }
    setState(() => _aliases = next);
    await DeviceMarks(ref.read(secureStoreProvider))
        .writeAliases(_profileId, next);
  }

  Future<void> _refresh() async {
    await ref.read(devicesControllerProvider.notifier).retry();
    await _loadThumbs();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    ref
        .read(devicesForegroundProvider.notifier)
        .update(state == AppLifecycleState.resumed);
    if (state == AppLifecycleState.resumed) unawaited(_loadThumbs());
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(devicesControllerProvider, (
      AsyncValue<DevicesState>? previous,
      AsyncValue<DevicesState> next,
    ) {
      if (next.hasError && next.error is SessionLostException) {
        unawaited(ref.read(authControllerProvider.notifier).markLoggedOut());
      }
      if (next.hasValue) StartupMark.deviceListShown();
    });
    final AsyncValue<DevicesState> async = ref.watch(devicesControllerProvider);
    if (async.hasError && async.error is SessionLostException) {
      return const SizedBox.shrink();
    }
    final Capabilities caps = ref.watch(capabilitiesProvider);
    final MobileConfig? config = ref.watch(mobileConfigProvider).asData?.value;
    final DevicesState? data = async.asData?.value;
    final String? failure = data == null && async.hasError
        ? _failureMessage(async.error)
        : data?.errorMessage;
    final ServerProfile? profile = _profile;
    return DevicesBody(
      loading: async.isLoading && !async.hasValue,
      rows: data?.rows ?? const <DeviceRow>[],
      errorMessage: failure,
      serverName: config?.branding == null
          ? profile?.displayName
          : BrandTheme.fromConfig(config?.branding).productName,
      serverCount: _profileCount,
      promptRelogin: caps.promptRelogin,
      onRelogin: () {
        unawaited(ref.read(authControllerProvider.notifier).logout());
      },
      onServers: () => context.push('/me/servers'),
      onRetry: () {
        unawaited(ref.read(devicesControllerProvider.notifier).retry());
      },
      onOpen: (String instanceId) {
        unawaited(context.push('/devices/$instanceId'));
      },
      onRelease: (DeviceRow row) async {
        if (row.elsewhereSessionId != null) {
          await ref
              .read(devicesControllerProvider.notifier)
              .releaseInherited(row);
          return;
        }
        await ref.read(sessionControllerProvider.notifier).release();
        await _refresh();
      },
      onRefresh: _refresh,
      view: _view,
      onViewChanged: (DeviceView view) => unawaited(_setView(view)),
      pinned: _pins,
      aliases: _aliases,
      groups: _groups,
      thumbs: _thumbs,
      usedAt: _usedAt,
      onTogglePin: (String id) {
        unawaited(_togglePin(id));
      },
      onRename: (String id, String alias) {
        unawaited(_rename(id, alias));
      },
    );
  }

  String _failureMessage(Object? error) {
    if (error is ApiCallException) return error.message;
    if (error == null) {
      return messageForApiCode(AppLocalizations.of(context), null);
    }
    return messageForTransportError(AppLocalizations.of(context), error);
  }
}

class DevicesBody extends StatefulWidget {
  const DevicesBody({
    required this.rows,
    required this.errorMessage,
    required this.onRetry,
    this.loading = false,
    this.serverName,
    this.serverCount = 1,
    this.promptRelogin = false,
    this.onRelogin,
    this.onServers,
    this.onOpen,
    this.onRelease,
    this.onRefresh,
    this.view = DeviceView.cards,
    this.onViewChanged,
    this.pinned = const <String>{},
    this.aliases = const <String, String>{},
    this.groups = const <DeviceGroup>[],
    this.thumbs = const <String, String>{},
    this.usedAt = const <String, DateTime>{},
    this.onTogglePin,
    this.onRename,
    this.now,
    super.key,
  });

  final List<DeviceRow> rows;
  final String? errorMessage;
  final VoidCallback onRetry;
  final bool loading;
  final String? serverName;
  final int serverCount;
  final bool promptRelogin;
  final VoidCallback? onRelogin;
  final VoidCallback? onServers;
  final void Function(String instanceId)? onOpen;
  final Future<void> Function(DeviceRow row)? onRelease;
  final Future<void> Function()? onRefresh;
  final DeviceView view;
  final ValueChanged<DeviceView>? onViewChanged;
  final Set<String> pinned;
  final Map<String, String> aliases;
  final List<DeviceGroup> groups;
  final Map<String, String> thumbs;
  final Map<String, DateTime> usedAt;
  final void Function(String id)? onTogglePin;
  final void Function(String id, String alias)? onRename;

  /// Clock for "last used"; tests pin it.
  final DateTime Function()? now;

  @override
  State<DevicesBody> createState() => _DevicesBodyState();
}

class _DevicesBodyState extends State<DevicesBody> {
  final TextEditingController _search = TextEditingController();
  String _query = '';
  DeviceAvailability? _availability;
  String? _groupId;

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  DeviceGroup? _selectedGroup() {
    for (final DeviceGroup group in widget.groups) {
      if (group.id == _groupId) return group;
    }
    return null;
  }

  void _clearFilters() {
    _search.clear();
    setState(() {
      _query = '';
      _availability = null;
      _groupId = null;
    });
  }

  Future<void> _pickGroup(BuildContext context) async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final String? picked = await showRcSheet<String>(
      context: context,
      title: l10n.filterGroup,
      builder: (BuildContext sheetContext) {
        return Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            ListTileRow(
              title: l10n.groupAll,
              trailing: _groupId == null ? const Icon(Icons.check) : null,
              onTap: () => Navigator.of(sheetContext).pop(''),
            ),
            for (final DeviceGroup group in widget.groups)
              ListTileRow(
                title: group.name,
                trailing: _groupId == group.id ? const Icon(Icons.check) : null,
                onTap: () => Navigator.of(sheetContext).pop(group.id),
              ),
          ],
        );
      },
    );
    if (picked == null || !mounted) return;
    setState(() => _groupId = picked.isEmpty ? null : picked);
  }

  Future<void> _showCardSheet(BuildContext context, DeviceRow row) async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool pinned = widget.pinned.contains(row.id);
    final RcPalette palette = RcPalette.of(context);
    await showRcSheet<void>(
      context: context,
      title: deviceTitle(row, widget.aliases),
      builder: (BuildContext sheetContext) {
        return Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            if (widget.onTogglePin != null)
              ListTileRow(
                leading: Icon(pinned ? Icons.star : Icons.star_border),
                title: pinned ? l10n.unpinDevice : l10n.pinDevice,
                trailing: const SizedBox.shrink(),
                onTap: () {
                  Navigator.of(sheetContext).pop();
                  widget.onTogglePin?.call(row.id);
                },
              ),
            if (widget.onRename != null)
              ListTileRow(
                leading: const Icon(Icons.edit_outlined),
                title: l10n.renameDevice,
                trailing: const SizedBox.shrink(),
                onTap: () {
                  Navigator.of(sheetContext).pop();
                  unawaited(_askAlias(context, row));
                },
              ),
            ListTileRow(
              leading: const Icon(Icons.info_outline),
              title: l10n.deviceDetails,
              trailing: const SizedBox.shrink(),
              onTap: () {
                Navigator.of(sheetContext).pop();
                widget.onOpen?.call(row.id);
              },
            ),
            if (row.selfHere && widget.onRelease != null)
              ListTileRow(
                leading: Icon(Icons.logout, color: palette.danger),
                title: l10n.deviceReleaseMine,
                danger: true,
                trailing: const SizedBox.shrink(),
                onTap: () {
                  Navigator.of(sheetContext).pop();
                  unawaited(widget.onRelease!(row));
                },
              ),
          ],
        );
      },
    );
  }

  Future<void> _askAlias(BuildContext context, DeviceRow row) async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final TextEditingController controller = TextEditingController(
      text: widget.aliases[row.id] ?? '',
    );
    final String? alias = await showDialog<String>(
      context: context,
      builder: (BuildContext dialogContext) {
        return AlertDialog(
          title: Text(l10n.renameDevice),
          content: TextField(
            controller: controller,
            autofocus: true,
            decoration: InputDecoration(hintText: row.displayName),
          ),
          actions: <Widget>[
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(controller.text),
              child: Text(l10n.saveAlias),
            ),
          ],
        );
      },
    );
    controller.dispose();
    if (alias == null) return;
    widget.onRename?.call(row.id, alias);
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final bool failed = widget.errorMessage != null;
    final Map<DeviceAvailability, int> counts = availabilityCounts(widget.rows);
    final DeviceGroup? group = _selectedGroup();
    final List<DeviceRow> visible = filterDevices(
      rows: widget.rows,
      query: _query,
      aliases: widget.aliases,
      availability: _availability,
      groupInstanceIds: group == null
          ? null
          : Set<String>.of(group.instanceIds),
    );
    final List<DeviceRow> pinned = <DeviceRow>[
      for (final DeviceRow row in visible)
        if (widget.pinned.contains(row.id)) row,
    ];
    final List<DeviceRow> rest = <DeviceRow>[
      for (final DeviceRow row in visible)
        if (!widget.pinned.contains(row.id)) row,
    ];
    final bool ready = !failed && !widget.loading;
    final bool filteredEmpty =
        ready && widget.rows.isNotEmpty && visible.isEmpty;
    final double width = MediaQuery.sizeOf(context).width;
    final int columns = width >= 600 ? 3 : 2;

    final List<Widget> slivers = <Widget>[
      SliverToBoxAdapter(
        child: RcPageHeader(
          title: l10n.devicesTitle,
          actions: <Widget>[
            RcIconButton(
              key: const Key('devices-view-toggle'),
              icon: widget.view == DeviceView.cards
                  ? Icons.grid_view_rounded
                  : Icons.view_agenda_outlined,
              label: widget.view == DeviceView.cards
                  ? l10n.viewGrid
                  : l10n.viewCards,
              filled: true,
              onPressed: widget.onViewChanged == null
                  ? null
                  : () => widget.onViewChanged!(
                      widget.view == DeviceView.cards
                          ? DeviceView.grid
                          : DeviceView.cards,
                    ),
            ),
          ],
        ),
      ),
      SliverToBoxAdapter(
        child: _ServerChip(
          name: widget.serverName,
          count: widget.rows.length,
          healthy: !failed,
          switchable: widget.serverCount > 1,
          onTap: widget.onServers,
        ),
      ),
      if (widget.promptRelogin)
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(
              RcSpace.x4,
              RcSpace.x3,
              RcSpace.x4,
              0,
            ),
            child: ReloginBanner(onRelogin: widget.onRelogin),
          ),
        ),
      if (!failed)
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(
              RcSpace.x4,
              RcSpace.x3,
              RcSpace.x4,
              0,
            ),
            child: SearchField(
              hint: l10n.devicesSearch,
              controller: _search,
              onChanged: (String value) => setState(() => _query = value),
            ),
          ),
        ),
      if (!failed && widget.rows.isNotEmpty)
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.only(top: RcSpace.x3),
            child: FilterChipBar(
              key: const Key('devices-filters'),
              padding: const EdgeInsets.symmetric(horizontal: RcSpace.x4),
              chips: <RcChip>[
                RcChip(
                  label: l10n.filterAll,
                  count: widget.rows.length,
                  selected: _availability == null,
                  onTap: () => setState(() => _availability = null),
                ),
                for (final DeviceAvailability value
                    in DeviceAvailability.values)
                  if ((counts[value] ?? 0) > 0 || _availability == value)
                    RcChip(
                      label: _filterLabel(l10n, value),
                      count: counts[value] ?? 0,
                      selected: _availability == value,
                      onTap: () => setState(() {
                        _availability = _availability == value ? null : value;
                      }),
                    ),
                if (widget.groups.isNotEmpty)
                  RcChip(
                    label: group?.name ?? l10n.filterGroup,
                    selected: group != null,
                    dropdown: true,
                    onTap: () => unawaited(_pickGroup(context)),
                  ),
              ],
            ),
          ),
        ),
    ];

    if (widget.loading) {
      slivers.add(
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(
            RcSpace.x4,
            RcSpace.x5,
            RcSpace.x4,
            RcSpace.x4,
          ),
          sliver: SliverList.separated(
            itemCount: 4,
            separatorBuilder: (BuildContext context, int index) =>
                const SizedBox(height: RcSpace.x3),
            itemBuilder: (BuildContext context, int index) =>
                const SkeletonCard(),
          ),
        ),
      );
    } else if (failed) {
      slivers.add(
        SliverFillRemaining(
          hasScrollBody: false,
          child: ErrorState(
            icon: Icons.cloud_off_outlined,
            title: widget.errorMessage ?? '',
            body: '',
            actionLabel: l10n.devicesRetry,
            onAction: widget.onRetry,
          ),
        ),
      );
    } else if (widget.rows.isEmpty) {
      slivers.add(
        SliverFillRemaining(
          hasScrollBody: false,
          child: EmptyState(
            icon: Icons.phone_android_outlined,
            title: l10n.devicesEmptyTitle,
            body: l10n.devicesEmptyBody,
            actionLabel: l10n.devicesRetry,
            onAction: widget.onRetry,
          ),
        ),
      );
    } else if (filteredEmpty) {
      slivers.add(
        SliverFillRemaining(
          hasScrollBody: false,
          child: EmptyState(
            icon: Icons.filter_alt_off_outlined,
            title: l10n.filterEmpty,
            body: '',
            actionLabel: l10n.filterClear,
            onAction: _clearFilters,
          ),
        ),
      );
    } else {
      void section(String? label, List<DeviceRow> rows) {
        if (rows.isEmpty) return;
        if (label != null) {
          slivers.add(
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: RcSpace.x4),
                child: RcSectionLabel(label, top: RcSpace.x5),
              ),
            ),
          );
        }
        final EdgeInsets pad = EdgeInsets.fromLTRB(
          RcSpace.x4,
          label == null ? RcSpace.x4 : 0,
          RcSpace.x4,
          0,
        );
        if (widget.view == DeviceView.grid) {
          slivers.add(
            SliverPadding(
              padding: pad,
              sliver: SliverGrid.builder(
                gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                  crossAxisCount: columns,
                  crossAxisSpacing: RcSpace.x3,
                  mainAxisSpacing: RcSpace.x3,
                  childAspectRatio: 9 / 16,
                ),
                itemCount: rows.length,
                itemBuilder: (BuildContext context, int index) {
                  final DeviceRow row = rows[index];
                  return _DeviceGridTile(
                    key: ValueKey<String>(row.id),
                    row: row,
                    title: deviceTitle(row, widget.aliases),
                    thumbnailPath: widget.thumbs[row.id],
                    onTap: () => widget.onOpen?.call(row.id),
                    onLongPress: () => _showCardSheet(context, row),
                  );
                },
              ),
            ),
          );
          return;
        }
        slivers.add(
          SliverPadding(
            padding: pad,
            sliver: SliverList.separated(
              itemCount: rows.length,
              separatorBuilder: (BuildContext context, int index) =>
                  const SizedBox(height: RcSpace.x3),
              itemBuilder: (BuildContext context, int index) {
                final DeviceRow row = rows[index];
                return _DeviceCard(
                  key: ValueKey<String>(row.id),
                  row: row,
                  title: deviceTitle(row, widget.aliases),
                  pinned: widget.pinned.contains(row.id),
                  thumbnailPath: widget.thumbs[row.id],
                  usedAt: widget.usedAt[row.id],
                  now: widget.now?.call() ?? DateTime.now(),
                  onTogglePin: widget.onTogglePin == null
                      ? null
                      : () => widget.onTogglePin!(row.id),
                  onTap: () => widget.onOpen?.call(row.id),
                  onLongPress: () => _showCardSheet(context, row),
                );
              },
            ),
          ),
        );
      }

      if (pinned.isEmpty) {
        section(null, rest);
      } else {
        section(l10n.sectionPinned, pinned);
        section(l10n.sectionAllDevices, rest);
      }
      slivers.add(
        const SliverToBoxAdapter(child: SizedBox(height: RcSpace.x6)),
      );
    }

    final Widget scroll = CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(),
      slivers: slivers,
    );
    final Future<void> Function()? refresh = widget.onRefresh;
    return Scaffold(
      backgroundColor: palette.bg,
      body: SafeArea(
        bottom: false,
        child: refresh == null
            ? scroll
            : RefreshIndicator(onRefresh: refresh, child: scroll),
      ),
    );
  }
}

class _ServerChip extends StatelessWidget {
  const _ServerChip({
    required this.name,
    required this.count,
    required this.healthy,
    required this.switchable,
    required this.onTap,
  });

  final String? name;
  final int count;
  final bool healthy;
  final bool switchable;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final String label = name ?? l10n.appTitle;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: RcSpace.x2),
      child: Align(
        alignment: Alignment.centerLeft,
        child: InkWell(
          key: const Key('devices-server-chip'),
          borderRadius: BorderRadius.circular(RcRadius.sm),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: RcSpace.x2,
              vertical: RcSpace.x1,
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                Container(
                  width: 8,
                  height: 8,
                  decoration: BoxDecoration(
                    color: healthy ? palette.success : palette.danger,
                    shape: BoxShape.circle,
                  ),
                ),
                const SizedBox(width: RcSpace.x2),
                Text(
                  label,
                  style: RcType.label.copyWith(
                    color: palette.textPrimary,
                    fontSize: 14,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                Text(
                  ' · ${l10n.deviceCount(count)}',
                  style: RcType.label.copyWith(
                    color: palette.textSecondary,
                    fontSize: 14,
                  ),
                ),
                if (switchable || onTap != null)
                  Icon(
                    Icons.expand_more,
                    size: 18,
                    color: palette.textSecondary,
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _DeviceCard extends StatelessWidget {
  const _DeviceCard({
    required this.row,
    required this.title,
    required this.pinned,
    required this.now,
    this.thumbnailPath,
    this.usedAt,
    this.onTogglePin,
    this.onTap,
    this.onLongPress,
    super.key,
  });

  final DeviceRow row;
  final String title;
  final bool pinned;
  final DateTime now;
  final String? thumbnailPath;
  final DateTime? usedAt;
  final VoidCallback? onTogglePin;
  final VoidCallback? onTap;
  final VoidCallback? onLongPress;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final DeviceAvailability availability = availabilityOf(row);
    final bool dim =
        availability == DeviceAvailability.stopped ||
        availability == DeviceAvailability.offline;
    final String spec = deviceSpecLine(row);
    final String? note = _note(l10n, availability);
    return GestureDetector(
      onLongPress: onLongPress,
      child: RcCard(
        onTap: onTap,
        padding: const EdgeInsets.all(RcSpace.x3),
        child: SizedBox(
          height: 96,
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              DeviceThumb(
                key: ValueKey<String>('thumb-${row.id}'),
                path: thumbnailPath,
                width: 56,
                height: 96,
                dim: dim,
              ),
              const SizedBox(width: RcSpace.x4),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    // The name keeps at least 55 % of the row; a long
                    // status ("you are using it elsewhere") ellipsizes
                    // instead of squeezing the name to one letter.
                    LayoutBuilder(
                      builder: (BuildContext context, BoxConstraints box) {
                        return Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: <Widget>[
                            Expanded(
                              child: Padding(
                                padding: const EdgeInsets.only(top: 2),
                                child: Text(
                                  title,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: RcType.titleM.copyWith(
                                    color: palette.textPrimary,
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: RcSpace.x2),
                            ConstrainedBox(
                              constraints: BoxConstraints(
                                maxWidth: box.maxWidth * 0.45,
                              ),
                              child: StatusPill(
                                key: ValueKey<String>('status-${row.id}'),
                                label: deviceStatusLabel(
                                  l10n,
                                  availability,
                                  row.occupant,
                                ),
                                tone: deviceStatusTone(availability),
                              ),
                            ),
                          ],
                        );
                      },
                    ),
                    if (spec.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: Text(
                          spec,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: RcType.label.copyWith(
                            color: palette.textSecondary,
                          ),
                        ),
                      ),
                    const Spacer(),
                    Row(
                      children: <Widget>[
                        Expanded(
                          child: Text(
                            note ?? '',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: RcType.caption.copyWith(
                              color: palette.textTertiary,
                            ),
                          ),
                        ),
                        if (onTogglePin != null)
                          Semantics(
                            button: true,
                            label: pinned ? l10n.unpinDevice : l10n.pinDevice,
                            child: InkResponse(
                              key: ValueKey<String>('pin-${row.id}'),
                              onTap: onTogglePin,
                              radius: 22,
                              child: SizedBox(
                                width: 36,
                                height: 36,
                                child: Icon(
                                  pinned
                                      ? Icons.star_rounded
                                      : Icons.star_outline_rounded,
                                  size: 24,
                                  color: pinned
                                      ? palette.warning
                                      : palette.textTertiary,
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  String? _note(AppLocalizations l10n, DeviceAvailability availability) {
    if (availability == DeviceAvailability.busy) {
      final String? occupant = row.occupant;
      return occupant == null || occupant.isEmpty
          ? l10n.deviceOccupiedUnknown
          : l10n.deviceOccupied(occupant);
    }
    final DateTime? used = usedAt;
    if (used == null) return null;
    return l10n.deviceLastUsed(relativeTime(l10n, used, now));
  }
}

class _DeviceGridTile extends StatelessWidget {
  const _DeviceGridTile({
    required this.row,
    required this.title,
    this.thumbnailPath,
    this.onTap,
    this.onLongPress,
    super.key,
  });

  final DeviceRow row;
  final String title;
  final String? thumbnailPath;
  final VoidCallback? onTap;
  final VoidCallback? onLongPress;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final DeviceAvailability availability = availabilityOf(row);
    final bool dim =
        availability == DeviceAvailability.stopped ||
        availability == DeviceAvailability.offline;
    final String status = deviceStatusLabel(l10n, availability, row.occupant);
    return Semantics(
      button: true,
      label: '$title, $status',
      child: GestureDetector(
        onTap: onTap == null
            ? null
            : () {
                RcFeedback.selection();
                onTap!();
              },
        onLongPress: onLongPress,
        child: DecoratedBox(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(RcRadius.lg),
            border: Border.all(color: palette.border),
          ),
          child: Stack(
            fit: StackFit.expand,
            children: <Widget>[
              DeviceThumb(path: thumbnailPath, radius: RcRadius.lg, dim: dim),
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: Container(
                  padding: const EdgeInsets.fromLTRB(
                    RcSpace.x3,
                    RcSpace.x8,
                    RcSpace.x3,
                    RcSpace.x3,
                  ),
                  decoration: const BoxDecoration(
                    borderRadius: BorderRadius.vertical(
                      bottom: Radius.circular(RcRadius.lg),
                    ),
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: <Color>[
                        RcPalette.captionScrimTop,
                        RcPalette.captionScrimBottom,
                      ],
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: <Widget>[
                      Text(
                        title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: RcType.titleM.copyWith(
                          color: RcPalette.streamOnOverlay,
                          fontSize: 15,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Row(
                        children: <Widget>[
                          Container(
                            width: 6,
                            height: 6,
                            decoration: BoxDecoration(
                              color: deviceStatusDot(palette, availability),
                              shape: BoxShape.circle,
                            ),
                          ),
                          const SizedBox(width: RcSpace.x1),
                          Expanded(
                            child: Text(
                              status,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: RcType.caption.copyWith(
                                color: RcPalette.streamOnOverlay,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

String _filterLabel(AppLocalizations l10n, DeviceAvailability value) {
  return switch (value) {
    DeviceAvailability.idle => l10n.filterIdle,
    DeviceAvailability.mine => l10n.filterMine,
    DeviceAvailability.mineElsewhere => l10n.filterElsewhere,
    DeviceAvailability.busy => l10n.filterBusy,
    DeviceAvailability.stopped => l10n.filterStopped,
    DeviceAvailability.offline => l10n.filterOffline,
  };
}
