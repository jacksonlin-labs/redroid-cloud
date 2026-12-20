import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/core/ui/page_header.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/core/ui/time_text.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_controller.dart';
import 'package:redroid_mobile/features/shell/app_shell.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_model.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_repository.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_sheet.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_takeover.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_model.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_refresh.dart';
import 'package:redroid_mobile/features/tasks/jobs/jobs_repository.dart';
import 'package:redroid_mobile/features/tasks/run_script/run_script_sheet.dart';
import 'package:redroid_mobile/features/tasks/task_labels.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// 02 §5.11: script jobs and Agent runs in one list, newest first, split
/// into running and finished; "New" offers what this user may start.
class TasksPage extends ConsumerStatefulWidget {
  const TasksPage({super.key});

  @override
  ConsumerState<TasksPage> createState() => _TasksPageState();
}

class _TasksPageState extends ConsumerState<TasksPage> {
  List<JobSummary> _jobs = const <JobSummary>[];
  List<AgentRunSummary> _runs = const <AgentRunSummary>[];
  bool _loaded = false;
  bool _activeOnly = true;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    final Capabilities caps = ref.read(capabilitiesProvider);
    try {
      final List<JobSummary> jobs = caps.canViewJobs
          ? await ref.read(jobsRepositoryProvider).listJobs()
          : const <JobSummary>[];
      final List<AgentRunSummary> runs = caps.canRunAgent
          ? await ref.read(agentRepositoryProvider).listRuns()
          : const <AgentRunSummary>[];
      if (!mounted) return;
      setState(() {
        _jobs = jobs;
        _runs = runs;
        _loaded = true;
      });
    } on SessionLostException {
      return;
    } on IOException {
      if (mounted) setState(() => _loaded = true);
    }
  }

  Future<void> _takeover(String runId) async {
    final AgentRepository agents = ref.read(agentRepositoryProvider);
    await AgentTakeover(
      takeover: agents.takeover,
      read: agents.read,
      pause: () => Future<void>.delayed(const Duration(milliseconds: 500)),
      openSession: (String instanceId) async {
        if (!mounted) return;
        context.go('/devices/$instanceId/connect');
      },
    ).acquire(runId);
  }

  bool get _anyActive =>
      _jobs.any((JobSummary job) => jobIsActive(job.status)) ||
      _runs.any((AgentRunSummary run) => agentIsActive(run.status));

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
    final DateTime now = DateTime.now();
    final List<_Entry> entries = <_Entry>[
      for (final JobSummary job in _jobs)
        if (_activeOnly == jobIsActive(job.status))
          _Entry(job.createdTime, job: job),
      for (final AgentRunSummary run in _runs)
        if (_activeOnly == agentIsActive(run.status))
          _Entry(run.createdAt, run: run),
    ]..sort(_Entry.newestFirst);

    final Widget list = CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(),
      slivers: <Widget>[
        SliverToBoxAdapter(
          child: RcPageHeader(
            title: l10n.tabTasks,
            actions: <Widget>[
              if (caps.canRunScripts || caps.canRunAgent)
                _NewButton(
                  canScript: caps.canRunScripts,
                  canAgent: caps.canRunAgent,
                  onScript: () => unawaited(_openRun()),
                  onAgent: () => unawaited(_openAgent()),
                ),
            ],
          ),
        ),
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(
              RcSpace.x4,
              RcSpace.x2,
              RcSpace.x4,
              RcSpace.x3,
            ),
            child: _Segmented(
              labels: <String>[l10n.taskActive, l10n.taskEnded],
              selected: _activeOnly ? 0 : 1,
              onSelected: (int index) =>
                  setState(() => _activeOnly = index == 0),
            ),
          ),
        ),
        if (!_loaded)
          const SliverFillRemaining(
            hasScrollBody: false,
            child: Center(child: CircularProgressIndicator()),
          )
        else if (entries.isEmpty)
          SliverFillRemaining(
            hasScrollBody: false,
            child: _Empty(
              title: _activeOnly ? l10n.taskEmptyActive : l10n.taskEmptyEnded,
              body: l10n.tasksEmptyBody,
              palette: palette,
            ),
          )
        else
          SliverPadding(
            padding: const EdgeInsets.symmetric(horizontal: RcSpace.x4),
            sliver: SliverList.separated(
              itemCount: entries.length,
              separatorBuilder: (_, _) => const SizedBox(height: RcSpace.x3),
              itemBuilder: (BuildContext context, int index) {
                final _Entry entry = entries[index];
                final JobSummary? job = entry.job;
                if (job != null) {
                  return JobCard(
                    key: Key('job-${job.id}'),
                    job: job,
                    now: now,
                    onTap: () => unawaited(_openJob(job.id)),
                  );
                }
                final AgentRunSummary run = entry.run!;
                return AgentRunCard(
                  key: Key('agent-${run.id}'),
                  run: run,
                  deviceName: names[run.instanceId] ?? run.instanceId,
                  now: now,
                  onTap: () => unawaited(_openAgentRun(run.id)),
                  onTakeover: agentNeedsTakeover(run.status)
                      ? () => unawaited(_takeover(run.id))
                      : null,
                );
              },
            ),
          ),
        const SliverToBoxAdapter(child: SizedBox(height: RcSpace.x6)),
      ],
    );
    final Widget body = RefreshIndicator(onRefresh: _load, child: list);
    return Scaffold(
      backgroundColor: palette.bg,
      body: SafeArea(
        bottom: false,
        child: _anyActive
            ? JobRefresh(onTick: () => unawaited(_load()), child: body)
            : body,
      ),
    );
  }

  Future<void> _openJob(String id) async {
    await context.push('/tasks/jobs/$id');
    await _load();
  }

  Future<void> _openAgentRun(String id) async {
    await context.push('/tasks/agents/$id');
    await _load();
  }

  List<DeviceRow> _deviceRows() {
    return ref.read(devicesControllerProvider).asData?.value.rows ??
        const <DeviceRow>[];
  }

  Future<void> _openRun() async {
    final JobsRepository jobs = ref.read(jobsRepositoryProvider);
    final List<ScriptSummary> scripts = await jobs.listScripts();
    if (!mounted) return;
    final RunScriptChoice? choice = await showModalBottomSheet<RunScriptChoice>(
      context: context,
      isScrollControlled: true,
      // Above the tab bar and clear of the status bar.
      useRootNavigator: true,
      useSafeArea: true,
      backgroundColor: Colors.transparent,
      builder: (BuildContext sheetContext) {
        return Padding(
          padding: MediaQuery.viewInsetsOf(sheetContext),
          child: RunScriptSheet(scripts: scripts, devices: _deviceRows()),
        );
      },
    );
    if (choice == null || !mounted) return;
    final AppLocalizations l10n = AppLocalizations.of(context);
    try {
      final String? jobId = await jobs.runScript(
        choice.scriptId,
        choice.instanceIds,
      );
      if (!mounted) return;
      showRcToast(
        context,
        l10n.jobStarted(choice.instanceIds.length),
        success: true,
      );
      setState(() => _activeOnly = true);
      if (jobId != null) {
        await _openJob(jobId);
      } else {
        await _load();
      }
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
  }

  Future<void> _openAgent() async {
    final AgentRepository agents = ref.read(agentRepositoryProvider);
    final List<AgentModelChoice> models = await agents.listModels();
    if (!mounted) return;
    final AgentChoice? choice = await showModalBottomSheet<AgentChoice>(
      context: context,
      isScrollControlled: true,
      // Above the tab bar and clear of the status bar.
      useRootNavigator: true,
      useSafeArea: true,
      backgroundColor: Colors.transparent,
      builder: (BuildContext sheetContext) {
        return Padding(
          padding: MediaQuery.viewInsetsOf(sheetContext),
          child: AgentSheet(models: models, devices: _deviceRows()),
        );
      },
    );
    if (choice == null || !mounted) return;
    final AppLocalizations l10n = AppLocalizations.of(context);
    try {
      final AgentRunSummary run = await agents.start(
        instanceId: choice.instanceId,
        modelConfigId: choice.modelConfigId,
        goal: choice.goal,
      );
      if (!mounted) return;
      showRcToast(context, l10n.agentStarted, success: true);
      setState(() => _activeOnly = true);
      await _openAgentRun(run.id);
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
  }
}

class _Entry {
  _Entry(this.createdAt, {this.job, this.run});

  final DateTime? createdAt;
  final JobSummary? job;
  final AgentRunSummary? run;

  static int newestFirst(_Entry a, _Entry b) {
    final DateTime? left = a.createdAt;
    final DateTime? right = b.createdAt;
    if (left == null && right == null) return 0;
    if (left == null) return 1;
    if (right == null) return -1;
    return right.compareTo(left);
  }
}

/// "New": a menu when the user may start both kinds, a plain button when
/// only one.
class _NewButton extends StatelessWidget {
  const _NewButton({
    required this.canScript,
    required this.canAgent,
    required this.onScript,
    required this.onAgent,
  });

  final bool canScript;
  final bool canAgent;
  final VoidCallback onScript;
  final VoidCallback onAgent;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final Widget pill = Container(
      height: 36,
      padding: const EdgeInsets.symmetric(horizontal: RcSpace.x3),
      decoration: BoxDecoration(
        color: palette.primary,
        borderRadius: BorderRadius.circular(RcRadius.pill),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Icon(Icons.add, size: 20, color: palette.onPrimary),
          const SizedBox(width: RcSpace.x1),
          Text(
            l10n.taskNew,
            style: RcType.label.copyWith(color: palette.onPrimary),
          ),
        ],
      ),
    );
    if (canScript != canAgent) {
      return GestureDetector(
        key: const Key('task-new'),
        onTap: canScript ? onScript : onAgent,
        child: pill,
      );
    }
    return PopupMenuButton<bool>(
      key: const Key('task-new'),
      tooltip: l10n.taskNew,
      position: PopupMenuPosition.under,
      color: palette.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(RcRadius.md),
      ),
      onSelected: (bool agent) => agent ? onAgent() : onScript(),
      itemBuilder: (BuildContext context) => <PopupMenuEntry<bool>>[
        PopupMenuItem<bool>(
          key: const Key('task-new-script'),
          value: false,
          child: _MenuRow(Icons.play_circle_outline, l10n.taskNewScript),
        ),
        PopupMenuItem<bool>(
          key: const Key('task-new-agent'),
          value: true,
          child: _MenuRow(Icons.auto_awesome_outlined, l10n.taskNewAgent),
        ),
      ],
      child: pill,
    );
  }
}

class _MenuRow extends StatelessWidget {
  const _MenuRow(this.icon, this.text);

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return Row(
      children: <Widget>[
        Icon(icon, size: 20, color: palette.textSecondary),
        const SizedBox(width: RcSpace.x3),
        Text(text, style: RcType.body.copyWith(color: palette.textPrimary)),
      ],
    );
  }
}

class _Segmented extends StatelessWidget {
  const _Segmented({
    required this.labels,
    required this.selected,
    required this.onSelected,
  });

  final List<String> labels;
  final int selected;
  final ValueChanged<int> onSelected;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return Container(
      height: 40,
      padding: const EdgeInsets.all(RcSpace.x1),
      decoration: BoxDecoration(
        color: palette.surfaceMuted,
        borderRadius: BorderRadius.circular(RcRadius.md),
      ),
      child: Row(
        children: <Widget>[
          for (int index = 0; index < labels.length; index += 1)
            Expanded(
              child: GestureDetector(
                key: Key('task-segment-$index'),
                behavior: HitTestBehavior.opaque,
                onTap: () {
                  RcFeedback.selection();
                  onSelected(index);
                },
                child: AnimatedContainer(
                  duration: RcMotion.fast,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: index == selected
                        ? palette.surface
                        : Colors.transparent,
                    borderRadius: BorderRadius.circular(RcRadius.sm),
                  ),
                  child: Text(
                    labels[index],
                    style: RcType.label.copyWith(
                      color: index == selected
                          ? palette.textPrimary
                          : palette.textSecondary,
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _Empty extends StatelessWidget {
  const _Empty({
    required this.title,
    required this.body,
    required this.palette,
  });

  final String title;
  final String body;
  final RcPalette palette;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 320),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Icon(
              Icons.playlist_play_rounded,
              size: 72,
              color: palette.textTertiary,
            ),
            const SizedBox(height: RcSpace.x3),
            Text(
              title,
              style: RcType.titleM.copyWith(color: palette.textPrimary),
            ),
            const SizedBox(height: RcSpace.x1),
            Text(
              body,
              textAlign: TextAlign.center,
              style: RcType.body.copyWith(color: palette.textSecondary),
            ),
          ],
        ),
      ),
    );
  }
}

/// Job card: title, status, "N devices · outcome", start time; a thin
/// progress bar while it runs.
class JobCard extends StatelessWidget {
  const JobCard({
    required this.job,
    required this.now,
    required this.onTap,
    super.key,
  });

  final JobSummary job;
  final DateTime now;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final TaskCounts counts = job.counts ?? TaskCounts(queued: job.taskCount);
    final DateTime? created = job.createdTime;
    final bool active = jobIsActive(job.status);
    return RcCard(
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Expanded(
                child: Text(
                  jobTitle(l10n, job.script, job.actionType),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: RcType.titleM.copyWith(color: palette.textPrimary),
                ),
              ),
              const SizedBox(width: RcSpace.x2),
              StatusPill(
                label: jobStatusLabel(l10n, job.status),
                tone: jobTone(job.status),
              ),
            ],
          ),
          const SizedBox(height: RcSpace.x1),
          Text(
            // Without platform counts only the device total is known.
            job.counts == null
                ? l10n.taskDevices(job.taskCount)
                : jobOutcomeLine(l10n, counts),
            style: RcType.label.copyWith(color: palette.textSecondary),
          ),
          if (created != null) ...<Widget>[
            const SizedBox(height: RcSpace.x1),
            Text(
              relativeTime(l10n, created, now),
              style: RcType.caption.copyWith(color: palette.textTertiary),
            ),
          ],
          if (active) ...<Widget>[
            const SizedBox(height: RcSpace.x3),
            ClipRRect(
              borderRadius: BorderRadius.circular(RcRadius.pill),
              child: LinearProgressIndicator(
                minHeight: 4,
                value: job.counts == null || counts.total == 0
                    ? null
                    : counts.done / counts.total,
                backgroundColor: palette.surfaceMuted,
                color: palette.primary,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class AgentRunCard extends StatelessWidget {
  const AgentRunCard({
    required this.run,
    required this.deviceName,
    required this.now,
    required this.onTap,
    required this.onTakeover,
    super.key,
  });

  final AgentRunSummary run;
  final String deviceName;
  final DateTime now;
  final VoidCallback onTap;
  final VoidCallback? onTakeover;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final DateTime? created = run.createdAt;
    return RcCard(
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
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
          const SizedBox(height: RcSpace.x2),
          Text(
            run.goal,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: RcType.titleM.copyWith(color: palette.textPrimary),
          ),
          const SizedBox(height: RcSpace.x1),
          Text(
            created == null
                ? deviceName
                : '$deviceName · ${relativeTime(l10n, created, now)}',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: RcType.label.copyWith(color: palette.textSecondary),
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
          if (onTakeover != null) ...<Widget>[
            const SizedBox(height: RcSpace.x3),
            SizedBox(
              width: double.infinity,
              child: FilledButton.tonal(
                key: Key('takeover-${run.id}'),
                onPressed: onTakeover,
                child: Text(l10n.taskTakeover),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// "✦ Agent" on a primaryContainer chip (02 §5.11).
class AgentBadge extends StatelessWidget {
  const AgentBadge({super.key});

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return Container(
      height: 22,
      padding: const EdgeInsets.symmetric(horizontal: RcSpace.x2),
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: palette.primaryContainer,
        borderRadius: BorderRadius.circular(RcRadius.pill),
      ),
      child: Text(
        '✦ Agent',
        style: RcType.caption.copyWith(
          color: palette.onPrimaryContainer,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }
}
