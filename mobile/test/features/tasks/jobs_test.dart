import 'package:redroid_mobile/features/tasks/jobs/jobs_repository.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/auth/renewal.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/config.dart';
import 'package:http/testing.dart';
import 'package:http/http.dart' as http;

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_model.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_refresh.dart';
import 'package:redroid_mobile/features/tasks/run_script/run_script_sheet.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  _runScriptSendsIdempotencyKey();
  test('job statuses map onto the status pill tones', () {
    expect(jobTone(JobStatus.queued), StatusTone.warning);
    expect(jobTone(JobStatus.running), StatusTone.info);
    expect(jobTone(JobStatus.partial), StatusTone.warning);
    expect(jobTone(JobStatus.succeeded), StatusTone.success);
    expect(jobTone(JobStatus.failed), StatusTone.danger);
    expect(jobTone(JobStatus.cancelled), StatusTone.neutral);
    expect(jobIsActive(JobStatus.running), isTrue);
    expect(jobIsActive(JobStatus.succeeded), isFalse);
  });

  test('a job list parses the data envelope', () {
    final List<JobSummary> jobs = parseJobs(<String, Object?>{
      'data': <String, Object?>{
        'jobs': <Object?>[
          <String, Object?>{
            'id': '11111111-1111-4111-8111-111111111111',
            'status': 'running',
            'action': <String, Object?>{'type': 'app.launch'},
            'actorUserId': '22222222-2222-4222-8222-222222222222',
            'createdAt': '2026-09-26T00:00:00Z',
            'finishedAt': null,
            'taskCount': 2,
          },
        ],
      },
    });
    expect(jobs.single.status, JobStatus.running);
    expect(jobs.single.taskCount, 2);
    expect(jobs.single.actionType, 'app.launch');
  });

  testWidgets('running jobs refresh every 5 seconds until the page leaves', (
    WidgetTester tester,
  ) async {
    int ticks = 0;
    await tester.pumpWidget(
      JobRefresh(
        onTick: () => ticks += 1,
        child: const SizedBox(key: Key('jobs')),
      ),
    );
    expect(ticks, 1);
    await tester.pump(const Duration(seconds: 5));
    expect(ticks, 2);
    await tester.pump(const Duration(seconds: 5));
    expect(ticks, 3);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 15));
    expect(ticks, 3);
  });

  testWidgets('run script: pick a script, then tap device rows, then run', (
    WidgetTester tester,
  ) async {
    RunScriptChoice? sent;
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('zh'),
        theme: rcTheme(Brightness.light),
        supportedLocales: AppLocalizations.supportedLocales,
        localizationsDelegates: const <LocalizationsDelegate<Object>>[
          AppLocalizations.delegate,
          GlobalMaterialLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate,
          GlobalCupertinoLocalizations.delegate,
        ],
        home: Builder(
          builder: (BuildContext context) => Scaffold(
            body: Center(
              child: TextButton(
                onPressed: () async {
                  sent = await showModalBottomSheet<RunScriptChoice>(
                    context: context,
                    isScrollControlled: true,
                    builder: (_) => RunScriptSheet(
                      scripts: const <ScriptSummary>[
                        ScriptSummary(
                          id: 'script-1',
                          name: '开机',
                          description: '打开设置',
                          publishedVersion: 3,
                        ),
                        ScriptSummary(
                          id: 'draft',
                          name: '草稿',
                          description: null,
                          publishedVersion: null,
                        ),
                      ],
                      devices: <DeviceRow>[
                        _row('dev-1', 'QA-03', DeviceTone.idle),
                        _row('dev-2', 'QA-04', DeviceTone.idle),
                        _row('dev-3', 'QA-05', DeviceTone.occupied),
                      ],
                    ),
                  );
                },
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    // Unpublished scripts cannot run.
    expect(find.byKey(const Key('script-draft')), findsNothing);
    expect(find.text('v3 · 打开设置'), findsOneWidget);
    await tester.tap(find.byKey(const Key('script-script-1')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('run-script-next')));
    await tester.pumpAndSettle();

    // The row is the target, not just the box; a busy device does nothing.
    await tester.tap(find.byKey(const Key('run-device-dev-1')));
    await tester.tap(find.byKey(const Key('run-device-dev-3')));
    await tester.pump();
    expect(find.text('运行（1 台）'), findsOneWidget);
    await tester.tap(find.byKey(const Key('run-select-all')));
    await tester.pump();
    expect(find.text('运行（2 台）'), findsOneWidget);
    await tester.tap(find.byKey(const Key('run-script-submit')));
    await tester.pumpAndSettle();
    expect(sent?.scriptId, 'script-1');
    expect(sent?.instanceIds, <String>['dev-1', 'dev-2']);
  });
}

DeviceRow _row(String id, String name, DeviceTone tone) {
  return DeviceRow(
    id: id,
    displayName: name,
    tone: tone,
    showLock: false,
    showChevron: true,
    promptReleaseElsewhere: false,
    androidRelease: '14',
    occupant: tone == DeviceTone.occupied ? 'alice' : null,
  );
}

// The LAN answered 400 and the App showed nothing: job creation requires
// an Idempotency-Key.
void _runScriptSendsIdempotencyKey() {
  test('running a script sends an idempotency key', () async {
    http.Request? seen;
    final JobsRepository repository = JobsRepository(
      client: SessionClient(
        httpClient: MockClient((http.Request request) async {
          seen = request;
          return http.Response('{"data":{}}', 201);
        }),
        store: _NoStore(),
        credentials: SessionCredentials(baseUrl: defaultPlatformBaseUrl)
          ..sessionToken = 'session-token-value-0123456789abcdef',
        now: () => DateTime.utc(2026, 9, 28),
        phase: () => RenewalPhase.idle,
      ),
    );
    await repository.runScript('script-1', <String>['ins-1']);
    expect(seen?.url.path, '/api/v1/automation/scripts/script-1/run');
    expect(seen?.headers['Idempotency-Key'], isNotEmpty);
    expect(jsonDecode(seen!.body), <String, Object?>{
      'instanceIds': <Object?>['ins-1'],
    });
  });
}

class _NoStore implements SecureStore {
  @override
  Future<void> delete(String key) async {}

  @override
  Future<String?> read(String key) async => null;

  @override
  Future<void> write(String key, String value) async {}
}
