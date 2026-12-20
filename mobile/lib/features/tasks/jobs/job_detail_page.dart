import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/capability/capabilities.dart';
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
import 'package:redroid_mobile/features/shell/app_shell.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_model.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_refresh.dart';
import 'package:redroid_mobile/features/tasks/jobs/jobs_repository.dart';
import 'package:redroid_mobile/features/tasks/task_labels.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// 02 §5.11 job detail: summary, one row per device (status, time taken,
/// why it failed), and "cancel job" while it runs.
class JobDetailPage extends ConsumerStatefulWidget {
  const JobDetailPage({required this.jobId, super.key});

  final String jobId;

  @override
  ConsumerState<JobDetailPage> createState() => _JobDetailPageState();
}

class _JobDetailPageState extends ConsumerState<JobDetailPage> {
  JobDetail? _job;
  bool _failed = false;
  bool _cancelling = false;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final JobDetail job = await ref
          .read(jobsRepositoryProvider)
          .getJob(widget.jobId);
      if (!mounted) return;
      setState(() {
        _job = job;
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
      title: l10n.jobCancelTitle,
      body: l10n.jobCancelBody,
      confirmLabel: l10n.jobCancel,
      cancelLabel: l10n.moreCancel,
    );
    if (!accepted || !mounted) return;
    setState(() => _cancelling = true);
    try {
      await ref.read(jobsRepositoryProvider).cancelJob(widget.jobId);
      if (mounted) showRcToast(context, l10n.jobCancelDone, success: true);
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
    if (mounted) setState(() => _cancelling = false);
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final Capabilities caps = ref.watch(capabilitiesProvider);
    final Map<String, String> names = <String, String>{
      for (final DeviceRow row
          in ref.watch(devicesControllerProvider).asData?.value.rows ??
              const <DeviceRow>[])
        row.id: row.displayName,
    };
    final JobDetail? job = _job;
    final DateTime now = DateTime.now();
    final bool active = job != null && jobIsActive(job.status);
    final Widget content;
    if (job == null) {
      content = _failed
          ? ErrorState(
              icon: Icons.error_outline,
              title: l10n.jobLoadFailed,
              body: '',
              actionLabel: l10n.devicesRetry,
              onAction: () => unawaited(_load()),
            )
          : const Center(child: CircularProgressIndicator());
    } else {
      final DateTime? created = job.createdAt;
      content = ListView(
        padding: const EdgeInsets.fromLTRB(
          RcSpace.x4,
          0,
          RcSpace.x4,
          RcSpace.x6,
        ),
        children: <Widget>[
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Expanded(
                child: Text(
                  jobTitle(l10n, job.script, job.actionType),
                  style: RcType.titleL.copyWith(color: palette.textPrimary),
                ),
              ),
              const SizedBox(width: RcSpace.x2),
              Padding(
                padding: const EdgeInsets.only(top: RcSpace.x1),
                child: StatusPill(
                  label: jobStatusLabel(l10n, job.status),
                  tone: jobTone(job.status),
                ),
              ),
            ],
          ),
          const SizedBox(height: RcSpace.x2),
          Text(
            jobOutcomeLine(l10n, job.counts),
            style: RcType.body.copyWith(color: palette.textSecondary),
          ),
          if (created != null)
            Text(
              [
                l10n.jobStartedAt(relativeTime(l10n, created, now)),
                if (job.script != null) l10n.scriptVersion(job.script!.version),
              ].join(' · '),
              style: RcType.caption.copyWith(color: palette.textTertiary),
            ),
          if (active) ...<Widget>[
            const SizedBox(height: RcSpace.x3),
            ClipRRect(
              borderRadius: BorderRadius.circular(RcRadius.pill),
              child: LinearProgressIndicator(
                minHeight: 4,
                value: job.counts.total == 0
                    ? null
                    : job.counts.done / job.counts.total,
                backgroundColor: palette.surfaceMuted,
                color: palette.primary,
              ),
            ),
          ],
          RcSectionLabel(l10n.jobDevices),
          RcGroupCard(
            children: <Widget>[
              for (final TaskRun task in job.tasks)
                _TaskRow(
                  key: Key('task-${task.id}'),
                  task: task,
                  name: names[task.instanceId] ?? task.instanceId,
                  now: now,
                ),
            ],
          ),
          if (active && caps.canCancelJobs) ...<Widget>[
            const SizedBox(height: RcSpace.x6),
            Center(
              child: _cancelling
                  ? const SizedBox(
                      width: 24,
                      height: 24,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : RcDangerTextButton(
                      key: const Key('job-cancel'),
                      label: l10n.jobCancel,
                      onPressed: () => unawaited(_cancel()),
                    ),
            ),
          ],
        ],
      );
    }
    return Scaffold(
      key: const Key('route-job'),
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
                  ? JobRefresh(onTick: () => unawaited(_load()), child: content)
                  : content,
            ),
          ],
        ),
      ),
    );
  }
}

class _TaskRow extends StatelessWidget {
  const _TaskRow({
    required this.task,
    required this.name,
    required this.now,
    super.key,
  });

  final TaskRun task;
  final String name;
  final DateTime now;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final Duration? elapsed = task.elapsed(now);
    final String? error = taskErrorText(l10n, task);
    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: RcSpace.x4,
        vertical: RcSpace.x3,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Row(
            children: <Widget>[
              Expanded(
                child: Text(
                  name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: RcType.body.copyWith(color: palette.textPrimary),
                ),
              ),
              const SizedBox(width: RcSpace.x2),
              Text(
                elapsed == null
                    ? l10n.jobNotStarted
                    : durationText(l10n, elapsed),
                style: RcType.caption.copyWith(color: palette.textTertiary),
              ),
              const SizedBox(width: RcSpace.x2),
              StatusPill(
                label: jobStatusLabel(l10n, task.status),
                tone: jobTone(task.status),
              ),
            ],
          ),
          if (error != null) ...<Widget>[
            const SizedBox(height: RcSpace.x1),
            Text(
              error,
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
              style: RcType.caption.copyWith(color: palette.danger),
            ),
          ],
        ],
      ),
    );
  }
}
