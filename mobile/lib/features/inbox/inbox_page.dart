import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/page_header.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/core/ui/time_text.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/inbox/inbox_model.dart';
import 'package:redroid_mobile/features/inbox/inbox_poll.dart';
import 'package:redroid_mobile/features/inbox/inbox_repository.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class InboxPage extends ConsumerStatefulWidget {
  const InboxPage({super.key});

  @override
  ConsumerState<InboxPage> createState() => _InboxPageState();
}

class _InboxPageState extends ConsumerState<InboxPage> {
  List<InboxItem> _items = const <InboxItem>[];
  DateTime? _lastSeen;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    final List<InboxItem> items;
    try {
      items = await ref.read(inboxRepositoryProvider).list();
    } on SessionLostException {
      return;
    }
    final DateTime? seen = await _readCursor();
    if (!mounted) return;
    setState(() {
      _items = items;
      _lastSeen = seen;
    });
    ref.read(inboxBadgeProvider.notifier).setCount(unreadCount(items, seen));
    if (TickerMode.valuesOf(context).enabled) await _markSeen(items);
  }

  Future<DateTime?> _readCursor() async {
    final String? raw = await ref
        .read(secureStoreProvider)
        .read(inboxCursorKey(_profileId()));
    if (raw == null || raw.isEmpty) return null;
    return DateTime.tryParse(raw);
  }

  String _profileId() {
    return prefProfileId(ref.read(sessionClientProvider).credentials.profileId);
  }

  Future<void> _markSeen(List<InboxItem> items) async {
    final DateTime? newest = newestAt(items);
    if (newest == null) return;
    await ref
        .read(secureStoreProvider)
        .write(inboxCursorKey(_profileId()), newest.toUtc().toIso8601String());
    if (!mounted) return;
    setState(() => _lastSeen = newest);
    ref.read(inboxBadgeProvider.notifier).setCount(0);
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final bool visible = TickerMode.valuesOf(context).enabled;
    final DateTime now = DateTime.now();
    final List<InboxItem> sorted = List<InboxItem>.of(_items)
      ..sort((InboxItem a, InboxItem b) => b.createdAt.compareTo(a.createdAt));
    final List<Widget> rows = <Widget>[];
    String? group;
    for (final InboxItem item in sorted) {
      final String label = _dayLabel(l10n, item.createdAt, now);
      if (label != group) {
        group = label;
        rows.add(
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: RcSpace.x4),
            child: RcSectionLabel(label, top: RcSpace.x4),
          ),
        );
      }
      rows.add(
        _InboxRow(
          key: Key('inbox-${item.id}'),
          item: item,
          title: _title(l10n, item),
          body: _body(context, item),
          time: relativeTime(l10n, item.createdAt, now),
          unread: _lastSeen == null || item.createdAt.isAfter(_lastSeen!),
          onTap: () {
            final String? location = inboxTargetLocation(item.target);
            if (location != null) context.push(location);
          },
        ),
      );
    }
    final Widget body = CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(),
      slivers: <Widget>[
        SliverToBoxAdapter(child: RcPageHeader(title: l10n.tabInbox)),
        if (_items.isEmpty)
          SliverFillRemaining(
            hasScrollBody: false,
            child: Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: <Widget>[
                  Icon(
                    Icons.inbox_outlined,
                    size: 72,
                    color: palette.textTertiary,
                  ),
                  const SizedBox(height: RcSpace.x3),
                  Text(
                    l10n.inboxEmpty,
                    style: RcType.titleM.copyWith(color: palette.textPrimary),
                  ),
                ],
              ),
            ),
          )
        else
          SliverList.list(children: rows),
        const SliverToBoxAdapter(child: SizedBox(height: RcSpace.x6)),
      ],
    );
    return Scaffold(
      backgroundColor: palette.bg,
      body: SafeArea(
        bottom: false,
        child: InboxPoll(
          active: visible,
          onTick: () => unawaited(_load()),
          child: RefreshIndicator(onRefresh: _load, child: body),
        ),
      ),
    );
  }

  String _dayLabel(AppLocalizations l10n, DateTime when, DateTime now) {
    final DateTime local = when.toLocal();
    final DateTime today = DateTime(now.year, now.month, now.day);
    if (!local.isBefore(today)) return l10n.inboxToday;
    if (!local.isBefore(today.subtract(const Duration(days: 1)))) {
      return l10n.inboxYesterday;
    }
    return l10n.inboxEarlier;
  }

  /// The platform writes its copy in Chinese: announcements are shown as
  /// sent, other kinds only in a Chinese UI (the title is always ours).
  String? _body(BuildContext context, InboxItem item) {
    if (item.body.isEmpty) return null;
    if (item.kind == InboxKind.announcement) return item.body;
    final bool zh = Localizations.localeOf(context).languageCode == 'zh';
    return zh ? item.body : null;
  }

  String _title(AppLocalizations l10n, InboxItem item) {
    return switch (item.kind) {
      InboxKind.announcement => item.title,
      InboxKind.jobFinished => l10n.inboxJobFinished,
      InboxKind.agentNeedsTakeover => l10n.inboxAgentTakeover,
      InboxKind.agentFinished => l10n.inboxAgentFinished,
      InboxKind.licenseExpiring => l10n.inboxLicenseExpiring,
      InboxKind.licenseGrace => l10n.inboxLicenseGrace,
      InboxKind.licenseExpired => l10n.inboxLicenseExpired,
    };
  }
}

/// 02 §5.12 row: 36 pt severity circle, title, two-line body, time, and a
/// 6 pt primary dot when unread.
class _InboxRow extends StatelessWidget {
  const _InboxRow({
    required this.item,
    required this.title,
    required this.body,
    required this.time,
    required this.unread,
    required this.onTap,
    super.key,
  });

  final InboxItem item;
  final String title;
  final String? body;
  final String time;
  final bool unread;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final (Color tint, Color fill, IconData icon) = switch (item.severity) {
      InboxSeverity.success => (
        palette.success,
        palette.successContainer,
        Icons.check_circle_outline,
      ),
      InboxSeverity.warning => (
        palette.warning,
        palette.warningContainer,
        Icons.warning_amber_rounded,
      ),
      InboxSeverity.danger => (
        palette.danger,
        palette.dangerContainer,
        Icons.error_outline,
      ),
      InboxSeverity.info => (
        palette.primary,
        palette.primaryContainer,
        switch (item.kind) {
          InboxKind.announcement => Icons.campaign_outlined,
          InboxKind.agentFinished ||
          InboxKind.agentNeedsTakeover => Icons.auto_awesome_outlined,
          _ => Icons.notifications_none,
        },
      ),
    };
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(
          RcSpace.x2,
          RcSpace.x3,
          RcSpace.x4,
          RcSpace.x3,
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            SizedBox(
              width: RcSpace.x2,
              height: 36,
              child: unread
                  ? Center(
                      child: Container(
                        key: const Key('inbox-unread'),
                        width: 6,
                        height: 6,
                        decoration: BoxDecoration(
                          color: palette.primary,
                          shape: BoxShape.circle,
                        ),
                      ),
                    )
                  : null,
            ),
            const SizedBox(width: RcSpace.x1),
            Container(
              width: 36,
              height: 36,
              decoration: BoxDecoration(color: fill, shape: BoxShape.circle),
              child: Icon(icon, size: 20, color: tint),
            ),
            const SizedBox(width: RcSpace.x3),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Row(
                    children: <Widget>[
                      Expanded(
                        child: Text(
                          title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: RcType.body.copyWith(
                            color: palette.textPrimary,
                            fontWeight: unread
                                ? FontWeight.w700
                                : FontWeight.w500,
                          ),
                        ),
                      ),
                      const SizedBox(width: RcSpace.x2),
                      Text(
                        time,
                        style: RcType.caption.copyWith(
                          color: palette.textTertiary,
                        ),
                      ),
                    ],
                  ),
                  if (body != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text(
                        body!,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: RcType.label.copyWith(
                          color: palette.textSecondary,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
