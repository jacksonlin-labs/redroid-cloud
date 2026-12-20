import 'package:redroid_mobile/features/tasks/agent/agent_model.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_model.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// Card and detail title: the script's name, else what the batch action
/// does, never the job UUID.
String jobTitle(AppLocalizations l10n, JobScript? script, String? actionType) {
  final String? name = script?.name;
  if (name != null) return name;
  return switch (actionType) {
    'app.install' => l10n.jobActionInstall,
    'app.uninstall' => l10n.jobActionUninstall,
    'app.launch' => l10n.jobActionLaunch,
    'app.stop' => l10n.jobActionStop,
    'file.push' => l10n.jobActionFilePush,
    'settings.set' => l10n.jobActionSettings,
    'screenshot.capture' => l10n.jobActionScreenshot,
    'device.reboot' => l10n.jobActionReboot,
    _ => l10n.taskScriptJob,
  };
}

String jobStatusLabel(AppLocalizations l10n, JobStatus status) {
  return switch (status) {
    JobStatus.queued => l10n.taskQueued,
    JobStatus.running => l10n.taskRunning,
    JobStatus.partial => l10n.taskPartial,
    JobStatus.succeeded => l10n.taskSucceeded,
    JobStatus.failed => l10n.taskFailed,
    JobStatus.cancelled => l10n.taskCancelled,
  };
}

String agentStatusLabel(AppLocalizations l10n, AgentRunStatus status) {
  return switch (status) {
    AgentRunStatus.queued => l10n.taskQueued,
    AgentRunStatus.running => l10n.taskRunning,
    AgentRunStatus.paused => l10n.taskNeedsTakeover,
    AgentRunStatus.partial => l10n.taskPartial,
    AgentRunStatus.succeeded => l10n.taskSucceeded,
    AgentRunStatus.failed => l10n.taskFailed,
    AgentRunStatus.budgetExhausted => l10n.taskBudgetExhausted,
    AgentRunStatus.cancelled => l10n.taskCancelled,
  };
}

/// "3 devices · 2 succeeded 1 failed". Only non-zero outcomes are named;
/// a job nothing has finished in yet names what is running or waiting.
String jobOutcomeLine(AppLocalizations l10n, TaskCounts counts) {
  final List<String> parts = <String>[
    if (counts.succeeded > 0) l10n.taskOkCount(counts.succeeded),
    if (counts.failed > 0) l10n.taskFailedCount(counts.failed),
    if (counts.cancelled > 0) l10n.taskCancelledCount(counts.cancelled),
    if (counts.running > 0) l10n.taskRunningCount(counts.running),
    if (counts.queued > 0) l10n.taskPendingCount(counts.queued),
  ];
  final String devices = l10n.taskDevices(counts.total);
  return parts.isEmpty ? devices : '$devices · ${parts.join(' ')}';
}

/// The device's own words when the platform has them (pm install output and
/// the like), else what the error code means.
String? taskErrorText(AppLocalizations l10n, TaskRun task) {
  final String? message = task.errorMessage;
  if (message != null && message.trim().isNotEmpty) return message.trim();
  return switch (task.errorCode) {
    null => null,
    'DEVICE_BUSY' => l10n.taskErrDeviceBusy,
    'LEASE_TIMEOUT' => l10n.taskErrLeaseTimeout,
    'FORBIDDEN' => l10n.taskErrForbidden,
    'UNSUPPORTED' => l10n.taskErrUnsupported,
    'TIMEOUT' => l10n.taskErrTimeout,
    'STEP_FAILED' => l10n.taskErrStepFailed,
    final String code => code,
  };
}

String durationText(AppLocalizations l10n, Duration elapsed) {
  final int total = elapsed.inSeconds < 0 ? 0 : elapsed.inSeconds;
  if (total == 0) return l10n.durationUnderSecond;
  if (total < 60) return l10n.durationSeconds(total);
  return l10n.durationMinutes(total ~/ 60, total % 60);
}
