import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';

enum JobStatus { queued, running, partial, succeeded, failed, cancelled }

JobStatus jobStatusOf(String raw) {
  for (final JobStatus status in JobStatus.values) {
    if (status.name == raw) return status;
  }
  return JobStatus.failed;
}

StatusTone jobTone(JobStatus status) {
  return switch (status) {
    JobStatus.queued => StatusTone.warning,
    JobStatus.running => StatusTone.info,
    JobStatus.partial => StatusTone.warning,
    JobStatus.succeeded => StatusTone.success,
    JobStatus.failed => StatusTone.danger,
    JobStatus.cancelled => StatusTone.neutral,
  };
}

bool jobIsActive(JobStatus status) {
  return status == JobStatus.queued || status == JobStatus.running;
}

/// Per-device outcomes (platform `taskCounts`, or counted from task runs).
class TaskCounts {
  const TaskCounts({
    this.queued = 0,
    this.running = 0,
    this.succeeded = 0,
    this.failed = 0,
    this.cancelled = 0,
  });

  final int queued;
  final int running;
  final int succeeded;
  final int failed;
  final int cancelled;

  int get total => queued + running + succeeded + failed + cancelled;
  int get done => succeeded + failed + cancelled;

  static TaskCounts? fromJson(Object? raw) {
    if (raw is! Map) return null;
    int read(String key) => raw[key] is int ? raw[key] as int : 0;
    return TaskCounts(
      queued: read('queued'),
      running: read('running'),
      succeeded: read('succeeded'),
      failed: read('failed'),
      cancelled: read('cancelled'),
    );
  }

  static TaskCounts of(Iterable<TaskRun> tasks) {
    int count(JobStatus status) =>
        tasks.where((TaskRun task) => task.status == status).length;
    return TaskCounts(
      queued: count(JobStatus.queued),
      running: count(JobStatus.running),
      succeeded: count(JobStatus.succeeded),
      failed: count(JobStatus.failed) + count(JobStatus.partial),
      cancelled: count(JobStatus.cancelled),
    );
  }
}

/// The script a `script.run` job executes. [name] is null on platforms that
/// predate it and once the script is deleted.
class JobScript {
  const JobScript({required this.id, required this.version, this.name});

  final String id;
  final int version;
  final String? name;

  static JobScript? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final Object? id = raw['id'];
    final Object? version = raw['version'];
    if (id is! String || version is! int) return null;
    final Object? name = raw['name'];
    return JobScript(
      id: id,
      version: version,
      name: name is String && name.isNotEmpty ? name : null,
    );
  }
}

class JobSummary {
  const JobSummary({
    required this.id,
    required this.status,
    required this.createdAt,
    required this.finishedAt,
    required this.taskCount,
    required this.actionType,
    this.script,
    this.counts,
  });

  final String id;
  final JobStatus status;
  final String createdAt;
  final String? finishedAt;
  final int taskCount;
  final String? actionType;
  final JobScript? script;
  final TaskCounts? counts;

  DateTime? get createdTime => DateTime.tryParse(createdAt);

  static JobSummary fromJson(Map<String, Object?> json) {
    final Object? action = json['action'];
    String? actionType;
    if (action is Map && action['type'] is String) {
      actionType = action['type'] as String;
    }
    return JobSummary(
      id: requiredString(json, 'id'),
      status: jobStatusOf(requiredString(json, 'status')),
      createdAt: requiredString(json, 'createdAt'),
      finishedAt: optionalString(json, 'finishedAt'),
      taskCount: json['taskCount'] is int ? json['taskCount'] as int : 0,
      actionType: actionType,
      script: JobScript.fromJson(json['script']),
      counts: TaskCounts.fromJson(json['taskCounts']),
    );
  }
}

class TaskRun {
  const TaskRun({
    required this.id,
    required this.instanceId,
    required this.status,
    this.errorCode,
    this.errorMessage,
    this.startedAt,
    this.finishedAt,
  });

  final String id;
  final String instanceId;
  final JobStatus status;
  final String? errorCode;
  final String? errorMessage;
  final DateTime? startedAt;
  final DateTime? finishedAt;

  /// Finished: start to finish. Running: start to [now]. Never started: null.
  Duration? elapsed(DateTime now) {
    final DateTime? start = startedAt;
    if (start == null) return null;
    return (finishedAt ?? now).difference(start);
  }

  static TaskRun fromJson(Map<String, Object?> json) {
    DateTime? time(String key) {
      final String? raw = optionalString(json, key);
      return raw == null ? null : DateTime.tryParse(raw);
    }

    return TaskRun(
      id: requiredString(json, 'id'),
      instanceId: requiredString(json, 'instanceId'),
      status: jobStatusOf(requiredString(json, 'status')),
      errorCode: optionalString(json, 'errorCode'),
      errorMessage: optionalString(json, 'errorMessage'),
      startedAt: time('startedAt'),
      finishedAt: time('finishedAt'),
    );
  }
}

class JobDetail {
  const JobDetail({
    required this.id,
    required this.status,
    required this.actionType,
    required this.tasks,
    this.script,
    this.createdAt,
    this.finishedAt,
  });

  final String id;
  final JobStatus status;
  final String? actionType;
  final JobScript? script;
  final List<TaskRun> tasks;
  final DateTime? createdAt;
  final DateTime? finishedAt;

  TaskCounts get counts => TaskCounts.of(tasks);

  static JobDetail fromJson(Map<String, Object?> body) {
    final Object? data = body['data'];
    final Map<String, Object?> json = data is Map ? jsonMap(data) : body;
    final Object? action = json['action'];
    final Object? runs = json['taskRuns'];
    DateTime? time(String key) {
      final String? raw = optionalString(json, key);
      return raw == null ? null : DateTime.tryParse(raw);
    }

    return JobDetail(
      id: requiredString(json, 'id'),
      status: jobStatusOf(requiredString(json, 'status')),
      actionType: action is Map && action['type'] is String
          ? action['type'] as String
          : null,
      script: JobScript.fromJson(json['script']),
      tasks: <TaskRun>[
        if (runs is List)
          for (final Object? item in runs)
            if (item is Map) TaskRun.fromJson(jsonMap(item)),
      ],
      createdAt: time('createdAt'),
      finishedAt: time('finishedAt'),
    );
  }
}

class ScriptSummary {
  const ScriptSummary({
    required this.id,
    required this.name,
    required this.description,
    required this.publishedVersion,
  });

  final String id;
  final String name;
  final String? description;
  final int? publishedVersion;

  static ScriptSummary fromJson(Map<String, Object?> json) {
    final Object? published = json['publishedVersion'];
    return ScriptSummary(
      id: requiredString(json, 'id'),
      name: requiredString(json, 'name'),
      description: optionalString(json, 'description'),
      publishedVersion: published is int ? published : null,
    );
  }
}

List<JobSummary> parseJobs(Map<String, Object?> body) {
  final Object? data = body['data'];
  final Map<String, Object?> envelope = data is Map ? jsonMap(data) : body;
  final Object? jobs = envelope['jobs'];
  if (jobs is! List) return const <JobSummary>[];
  return <JobSummary>[
    for (final Object? item in jobs)
      if (item is Map) JobSummary.fromJson(jsonMap(item)),
  ];
}

List<ScriptSummary> parseScripts(Map<String, Object?> body) {
  final Object? data = body['data'];
  final Map<String, Object?> envelope = data is Map ? jsonMap(data) : body;
  final Object? scripts = envelope['scripts'];
  if (scripts is! List) return const <ScriptSummary>[];
  return <ScriptSummary>[
    for (final Object? item in scripts)
      if (item is Map) ScriptSummary.fromJson(jsonMap(item)),
  ];
}
