import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_model.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_sheet.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_model.dart';
import 'package:redroid_mobile/features/tasks/jobs/tasks_page.dart';
import 'package:redroid_mobile/features/tasks/task_labels.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';
import 'package:redroid_mobile/l10n/app_localizations_zh.dart';

const String _jobId = '11111111-1111-4111-8111-111111111111';

Map<String, Object?> _job({
  Object? script,
  Object? counts,
  Object? action,
  String status = 'partial',
}) {
  return <String, Object?>{
    'id': _jobId,
    'status': status,
    'action': action,
    'actorUserId': '22222222-2222-4222-8222-222222222222',
    'createdAt': '2026-09-28T09:00:00Z',
    'finishedAt': null,
    'taskCount': 3,
    'script': ?script,
    'taskCounts': ?counts,
  };
}

void main() {
  final AppLocalizations zh = AppLocalizationsZh();

  test('a script job is titled by its script and counted per device', () {
    final JobSummary job = JobSummary.fromJson(
      _job(
        script: <String, Object?>{
          'id': '33333333-3333-4333-8333-333333333333',
          'version': 2,
          'name': '打开深色模式',
        },
        counts: <String, Object?>{
          'queued': 0,
          'running': 0,
          'succeeded': 2,
          'failed': 1,
          'cancelled': 0,
        },
      ),
    );
    expect(jobTitle(zh, job.script, job.actionType), '打开深色模式');
    expect(jobOutcomeLine(zh, job.counts!), '3 台设备 · 2 成功 1 失败');
  });

  test('an older platform still gets a readable title, never the UUID', () {
    final JobSummary batch = JobSummary.fromJson(
      _job(action: <String, Object?>{'type': 'app.launch'}),
    );
    expect(jobTitle(zh, batch.script, batch.actionType), '启动应用');
    final JobSummary script = JobSummary.fromJson(_job());
    expect(jobTitle(zh, script.script, script.actionType), '脚本作业');
    // A deleted script falls back the same way.
    final JobSummary deleted = JobSummary.fromJson(
      _job(
        script: <String, Object?>{
          'id': '33333333-3333-4333-8333-333333333333',
          'version': 1,
          'name': null,
        },
      ),
    );
    expect(deleted.script?.version, 1);
    expect(jobTitle(zh, deleted.script, deleted.actionType), '脚本作业');
  });

  test('job detail: per-device time taken and why it failed', () {
    final JobDetail detail = JobDetail.fromJson(<String, Object?>{
      'data': <String, Object?>{
        'id': _jobId,
        'status': 'running',
        'action': null,
        'script': <String, Object?>{
          'id': '33333333-3333-4333-8333-333333333333',
          'version': 2,
          'name': '打开深色模式',
        },
        'createdAt': '2026-09-28T09:00:00Z',
        'finishedAt': null,
        'taskRuns': <Object?>[
          _task('a', 'succeeded', started: '09:00:00', finished: '09:01:05'),
          _task(
            'b',
            'failed',
            started: '09:00:00',
            finished: '09:00:20',
            code: 'STEP_FAILED',
            message: 'INSTALL_FAILED_OLDER_SDK',
          ),
          _task('c', 'failed', code: 'DEVICE_BUSY'),
          _task('d', 'running', started: '09:00:30'),
        ],
        'queue': <String, Object?>{},
      },
    });
    final DateTime now = DateTime.parse('2026-09-28T09:01:00Z');
    expect(detail.script?.name, '打开深色模式');
    expect(detail.counts.total, 4);
    expect(detail.counts.done, 3);
    expect(durationText(zh, detail.tasks[0].elapsed(now)!), '1 分 5 秒');
    expect(durationText(zh, detail.tasks[3].elapsed(now)!), '30 秒');
    expect(detail.tasks[2].elapsed(now), isNull);
    // The device's own words win over the code.
    expect(taskErrorText(zh, detail.tasks[1]), 'INSTALL_FAILED_OLDER_SDK');
    expect(taskErrorText(zh, detail.tasks[2]), '设备正被人使用');
    expect(taskErrorText(zh, detail.tasks[0]), isNull);
  });

  testWidgets('a job card shows name, outcome and progress, not the id', (
    WidgetTester tester,
  ) async {
    final JobSummary job = JobSummary.fromJson(
      _job(
        status: 'running',
        script: <String, Object?>{
          'id': '33333333-3333-4333-8333-333333333333',
          'version': 2,
          'name': '打开深色模式',
        },
        counts: <String, Object?>{
          'queued': 1,
          'running': 1,
          'succeeded': 1,
          'failed': 0,
          'cancelled': 0,
        },
      ),
    );
    await tester.pumpWidget(
      _app(
        JobCard(
          job: job,
          now: DateTime.parse('2026-09-28T09:05:00Z'),
          onTap: () {},
        ),
      ),
    );
    expect(find.text('打开深色模式'), findsOneWidget);
    expect(find.text('运行中'), findsOneWidget);
    expect(find.text('3 台设备 · 1 成功 1 运行中 1 等待中'), findsOneWidget);
    expect(find.textContaining(_jobId), findsNothing);
    final LinearProgressIndicator bar = tester.widget(
      find.byType(LinearProgressIndicator),
    );
    expect(bar.value, closeTo(1 / 3, 0.001));
  });

  test('agent model choices parse only complete entries', () {
    final List<AgentModelChoice> models = parseAgentModels(<String, Object?>{
      'data': <String, Object?>{
        'models': <Object?>[
          <String, Object?>{
            'id': 'm1',
            'name': 'flash',
            'modelId': 'deepseek/deepseek-v4.1-flash',
          },
          <String, Object?>{'id': 'm2', 'name': 'broken'},
        ],
      },
    });
    expect(models.map((AgentModelChoice m) => m.id), <String>['m1']);
  });

  testWidgets('agent sheet starts only with a goal and an idle device', (
    WidgetTester tester,
  ) async {
    AgentChoice? chosen;
    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () async {
              chosen = await showModalBottomSheet<AgentChoice>(
                context: context,
                isScrollControlled: true,
                builder: (_) => AgentSheet(
                  models: const <AgentModelChoice>[
                    AgentModelChoice(id: 'm1', name: 'flash', modelId: 'x'),
                  ],
                  devices: <DeviceRow>[
                    _device('busy', DeviceTone.occupied),
                    _device('free', DeviceTone.idle),
                  ],
                ),
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    FilledButton start() => tester.widget<FilledButton>(
      find.descendant(
        of: find.byKey(const Key('agent-start')),
        matching: find.byType(FilledButton),
      ),
    );
    expect(start().onPressed, isNull);
    await tester.enterText(find.byKey(const Key('agent-goal')), '打开设置');
    await tester.tap(find.byKey(const Key('agent-device-busy')));
    await tester.pump();
    expect(start().onPressed, isNull);
    await tester.tap(find.byKey(const Key('agent-device-free')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('agent-start')));
    await tester.pumpAndSettle();
    expect(chosen?.goal, '打开设置');
    expect(chosen?.instanceId, 'free');
    expect(chosen?.modelConfigId, 'm1');
  });

  testWidgets('with no model to pick, the sheet says why', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _app(
        AgentSheet(
          models: const <AgentModelChoice>[],
          devices: <DeviceRow>[_device('free', DeviceTone.idle)],
        ),
      ),
    );
    expect(find.byKey(const Key('agent-no-models')), findsOneWidget);
  });
}

Map<String, Object?> _task(
  String id,
  String status, {
  String? started,
  String? finished,
  String? code,
  String? message,
}) {
  return <String, Object?>{
    'id': 'task-$id',
    'jobId': _jobId,
    'instanceId': 'ins-$id',
    'hostId': 'h',
    'attempt': 1,
    'status': status,
    'errorCode': code,
    'errorMessage': message,
    'startedAt': started == null ? null : '2026-09-28T${started}Z',
    'finishedAt': finished == null ? null : '2026-09-28T${finished}Z',
    'createdAt': '2026-09-28T09:00:00Z',
  };
}

DeviceRow _device(String id, DeviceTone tone) {
  return DeviceRow(
    id: id,
    displayName: id,
    tone: tone,
    showLock: false,
    showChevron: true,
    promptReleaseElsewhere: false,
    androidRelease: '14',
    occupant: tone == DeviceTone.occupied ? 'alice' : null,
  );
}

Widget _app(Widget home) {
  return MaterialApp(
    locale: const Locale('zh'),
    theme: rcTheme(Brightness.light),
    supportedLocales: AppLocalizations.supportedLocales,
    localizationsDelegates: const <LocalizationsDelegate<Object>>[
      AppLocalizations.delegate,
      GlobalMaterialLocalizations.delegate,
      GlobalWidgetsLocalizations.delegate,
      GlobalCupertinoLocalizations.delegate,
    ],
    home: Scaffold(body: home),
  );
}
