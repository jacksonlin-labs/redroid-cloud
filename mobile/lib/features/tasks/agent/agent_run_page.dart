import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/core/ui/page_header.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/core/ui/time_text.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_controller.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_model.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_repository.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_takeover.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_refresh.dart';
import 'package:redroid_mobile/features/tasks/jobs/tasks_page.dart';
import 'package:redroid_mobile/features/tasks/task_labels.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// One Agent run: the goal, where it runs, each step it took, and — while
/// it is going — take over or stop.
class AgentRunPage extends ConsumerStatefulWidget {
  const AgentRunPage({required this.runId, super.key});

  final String runId;

  @override
  ConsumerState<AgentRunPage> createState() => _AgentRunPageState();
}

class _AgentRunPageState extends ConsumerState<AgentRunPage> {
  AgentRunDetail? _detail;
  bool _failed = false;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final AgentRunDetail detail = await ref
          .read(agentRepositoryProvider)
          .detail(widget.runId);
      if (!mounted) return;
      setState(() {
        _detail = detail;
        _failed = false;
      });
    } on SessionLostException {
      return;
    } on ApiCallException {
      if (mounted) setState(() => _failed = true);
    } on IOException {
      if (mounted) setState(() => _failed = true);
    }
  }

  Future<void> _cancel() async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool accepted = await showConfirmDialog(
      context: context,
      title: l10n.agentCancelTitle,
      body: l10n.agentCancelBody,
      confirmLabel: l10n.agentCancelConfirm,
      cancelLabel: l10n.moreCancel,
    );
    if (!accepted || !mounted) return;
    setState(() => _busy = true);
    try {
      await ref.read(agentRepositoryProvider).cancel(widget.runId);
    } on ApiCallException catch (error) {
      if (mounted) showRcToast(context, error.message, success: false);
    } on IOException catch (error) {
      if (mounted) {
        showRcToast(
          context,
          messageForTransportError(l10n, error),
          success: false,
        );
      }
    }
    await _load();
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _takeover() async {
    final AgentRepository agents = ref.read(agentRepositoryProvider);
    setState(() => _busy = true);
    try {
      await AgentTakeover(
        takeover: agents.takeover,
        read: agents.read,
        pause: () => Future<void>.delayed(const Duration(milliseconds: 500)),
        openSession: (String instanceId) async {
          if (!mounted) return;
          context.go('/devices/$instanceId/connect');
        },
      ).acquire(widget.runId);
    } on Object {
      await _load();
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final AgentRunDetail? detail = _detail;
    final DateTime now = DateTime.now();
    final Map<String, String> names = <String, String>{
      for (final DeviceRow row
          in ref.watch(devicesControllerProvider).asData?.value.rows ??
              const <DeviceRow>[])
        row.id: row.displayName,
    };
    final bool active = detail != null && agentIsActive(detail.run.status);
    final Widget content;
    if (detail == null) {
      content = _failed
          ? ErrorState(
              icon: Icons.error_outline,
              title: l10n.agentLoadFailed,
              body: '',
              actionLabel: l10n.devicesRetry,
              onAction: () => unawaited(_load()),
            )
          : const Center(child: CircularProgressIndicator());
    } else {
      final AgentRunSummary run = detail.run;
      final DateTime? created = run.createdAt;
      content = ListView(
        padding: const EdgeInsets.fromLTRB(
          RcSpace.x4,
          0,
          RcSpace.x4,
          RcSpace.x6,
        ),
        children: <Widget>[
          Row(
            children: <Widget>[
              const AgentBadge(),
              const Spacer(),
              StatusPill(
                label: agentStatusLabel(l10n, run.status),
                tone: agentTone(run.status),
              ),
            ],
          ),
          const SizedBox(height: RcSpace.x3),
          Text(
            run.goal,
            style: RcType.titleL.copyWith(color: palette.textPrimary),
          ),
          const SizedBox(height: RcSpace.x2),
          Text(
            <String>[
              names[run.instanceId] ?? run.instanceId,
              if (created != null) relativeTime(l10n, created, now),
              if (detail.tokenUsed > 0) l10n.agentTokens(detail.tokenUsed),
            ].join(' · '),
            style: RcType.caption.copyWith(color: palette.textTertiary),
          ),
          if (run.status == AgentRunStatus.running) ...<Widget>[
            const SizedBox(height: RcSpace.x3),
            ClipRRect(
              borderRadius: BorderRadius.circular(RcRadius.pill),
              child: LinearProgressIndicator(
                minHeight: 4,
                backgroundColor: palette.surfaceMuted,
                color: palette.primary,
              ),
            ),
          ],
          if (active) ...<Widget>[
            const SizedBox(height: RcSpace.x4),
            RcSecondaryButton(
              key: const Key('agent-takeover'),
              label: l10n.taskTakeover,
              onPressed: _busy ? null : () => unawaited(_takeover()),
            ),
          ],
          RcSectionLabel(l10n.agentSteps),
          if (detail.steps.isEmpty)
            Text(
              l10n.agentNoSteps,
              style: RcType.body.copyWith(color: palette.textSecondary),
            )
          else
            RcGroupCard(
              children: <Widget>[
                for (final AgentStep step in detail.steps)
                  _StepRow(key: Key('agent-step-${step.sequence}'), step: step),
              ],
            ),
          if (active) ...<Widget>[
            const SizedBox(height: RcSpace.x6),
            Center(
              child: RcDangerTextButton(
                key: const Key('agent-cancel'),
                label: l10n.agentCancel,
                onPressed: _busy ? null : () => unawaited(_cancel()),
              ),
            ),
          ],
        ],
      );
    }
    return Scaffold(
      key: const Key('route-agent-run'),
      backgroundColor: palette.bg,
      body: SafeArea(
        bottom: false,
        child: Column(
          children: <Widget>[
            RcPageHeader(
              title: '',
              onBack: () =>
                  context.canPop() ? context.pop() : context.go('/tasks'),
            ),
            Expanded(
              child: active
                  ? JobRefresh(
                      interval: const Duration(seconds: 3),
                      onTick: () => unawaited(_load()),
                      child: content,
                    )
                  : content,
            ),
          ],
        ),
      ),
    );
  }
}

class _StepRow extends StatelessWidget {
  const _StepRow({required this.step, super.key});

  final AgentStep step;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final (IconData icon, Color color) = switch (step.status) {
      'succeeded' => (Icons.check_circle, palette.success),
      'failed' => (Icons.cancel, palette.danger),
      'running' => (Icons.more_horiz, palette.primary),
      _ => (Icons.radio_button_unchecked, palette.textTertiary),
    };
    final String? detail = step.errorMessage ?? step.summary;
    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: RcSpace.x4,
        vertical: RcSpace.x3,
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Icon(icon, size: 20, color: color),
          const SizedBox(width: RcSpace.x3),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Text(
                  '${step.sequence + 1}. ${step.toolName ?? AppLocalizations.of(context).agentThinking}',
                  style: RcType.body.copyWith(
                    color: palette.textPrimary,
                    fontFamily: 'monospace',
                  ),
                ),
                if (detail != null && detail.isNotEmpty)
                  Text(
                    detail,
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: RcType.caption.copyWith(
                      color: step.errorMessage != null
                          ? palette.danger
                          : palette.textSecondary,
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
