import 'package:redroid_mobile/core/http/json_body.dart';

enum InboxKind {
  jobFinished,
  agentNeedsTakeover,
  agentFinished,
  announcement,
  licenseExpiring,
  licenseGrace,
  licenseExpired,
}

InboxKind inboxKindOf(String raw) {
  return switch (raw) {
    'job.finished' => InboxKind.jobFinished,
    'agent.needs_takeover' => InboxKind.agentNeedsTakeover,
    'agent.finished' => InboxKind.agentFinished,
    'announcement' => InboxKind.announcement,
    'license.expiring' => InboxKind.licenseExpiring,
    'license.grace' => InboxKind.licenseGrace,
    'license.expired' => InboxKind.licenseExpired,
    _ => InboxKind.announcement,
  };
}

sealed class InboxTarget {
  const InboxTarget();
}

class InboxJob extends InboxTarget {
  const InboxJob(this.jobId);
  final String jobId;
}

class InboxAgent extends InboxTarget {
  const InboxAgent(this.runId, this.instanceId);
  final String runId;
  final String instanceId;
}

class InboxLicense extends InboxTarget {
  const InboxLicense();
}

class InboxNone extends InboxTarget {
  const InboxNone();
}

enum InboxSeverity { info, success, warning, danger }

class InboxItem {
  const InboxItem({
    required this.id,
    required this.kind,
    required this.title,
    required this.createdAt,
    required this.target,
    this.body = '',
    this.severity = InboxSeverity.info,
  });

  final String id;
  final InboxKind kind;
  final String title;
  final DateTime createdAt;
  final InboxTarget target;

  /// Platform copy (Chinese); shown as is for announcements and zh UIs.
  final String body;
  final InboxSeverity severity;

  factory InboxItem.fromJson(Map<String, Object?> json) {
    return InboxItem(
      id: requiredString(json, 'id'),
      kind: inboxKindOf(requiredString(json, 'kind')),
      title: requiredString(json, 'title'),
      body: json['body'] is String ? json['body']! as String : '',
      severity: switch (json['severity']) {
        'success' => InboxSeverity.success,
        'warning' => InboxSeverity.warning,
        'danger' => InboxSeverity.danger,
        _ => InboxSeverity.info,
      },
      createdAt: DateTime.parse(requiredString(json, 'createdAt')),
      target: _target(jsonMap(json['target'])),
    );
  }
}

InboxTarget _target(Map<String, Object?> json) {
  return switch (requiredString(json, 'type')) {
    'job' => InboxJob(requiredString(json, 'jobId')),
    'agent_run' => InboxAgent(
      requiredString(json, 'runId'),
      requiredString(json, 'instanceId'),
    ),
    'license' => const InboxLicense(),
    _ => const InboxNone(),
  };
}

List<InboxItem> parseInbox(Map<String, Object?> body) {
  final Object? data = body['data'];
  final Map<String, Object?> envelope = data is Map ? jsonMap(data) : body;
  final Object? items = envelope['items'];
  if (items is! List) return const <InboxItem>[];
  return <InboxItem>[
    for (final Object? item in items)
      if (item is Map) InboxItem.fromJson(jsonMap(item)),
  ];
}

String inboxCursorKey(String profileId) => 'inbox.lastSeenAt.$profileId';

int unreadCount(List<InboxItem> items, DateTime? lastSeen) {
  if (lastSeen == null) return items.length;
  return items
      .where((InboxItem item) => item.createdAt.isAfter(lastSeen))
      .length;
}

String inboxBadgeLabel(int count) {
  if (count <= 0) return '';
  if (count > 99) return '99+';
  return '$count';
}

DateTime? newestAt(List<InboxItem> items) {
  DateTime? newest;
  for (final InboxItem item in items) {
    if (newest == null || item.createdAt.isAfter(newest)) {
      newest = item.createdAt;
    }
  }
  return newest;
}

String? inboxTargetLocation(InboxTarget target) {
  return switch (target) {
    InboxJob(:final jobId) => '/tasks/jobs/$jobId',
    InboxAgent(:final instanceId) => '/devices/$instanceId/connect',
    InboxLicense() => '/me/admin',
    InboxNone() => null,
  };
}
