import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/features/inbox/inbox_model.dart';
import 'package:redroid_mobile/features/inbox/inbox_poll.dart';

InboxItem _item(String id, String type, DateTime at) {
  return InboxItem.fromJson(<String, Object?>{
    'id': id,
    'kind': 'announcement',
    'title': id,
    'createdAt': at.toUtc().toIso8601String(),
    'target': switch (type) {
      'job' => <String, Object?>{
        'type': 'job',
        'jobId': '11111111-1111-4111-8111-111111111111',
      },
      'agent' => <String, Object?>{
        'type': 'agent_run',
        'runId': '22222222-2222-4222-8222-222222222222',
        'instanceId': 'dev-9',
      },
      'license' => <String, Object?>{'type': 'license'},
      _ => <String, Object?>{'type': 'none'},
    },
  });
}

void main() {
  test('the badge counts items newer than the cursor', () {
    final DateTime seen = DateTime.utc(2026, 9, 1);
    final List<InboxItem> items = <InboxItem>[
      _item('a', 'none', DateTime.utc(2026, 8, 1)),
      _item('b', 'none', DateTime.utc(2026, 9, 2)),
      _item('c', 'none', DateTime.utc(2026, 9, 3)),
    ];
    expect(unreadCount(items, null), 3);
    expect(unreadCount(items, seen), 2);
    expect(inboxBadgeLabel(0), '');
    expect(inboxBadgeLabel(2), '2');
    expect(inboxBadgeLabel(120), '99+');
    expect(inboxCursorKey('p1'), 'inbox.lastSeenAt.p1');
  });

  testWidgets('polling stops while the app is in the background', (
    WidgetTester tester,
  ) async {
    int ticks = 0;
    Future<void> pump(bool active) {
      return tester.pumpWidget(
        InboxPoll(
          active: active,
          onTick: () => ticks += 1,
          child: const SizedBox(),
        ),
      );
    }

    await pump(true);
    expect(ticks, 1);
    await tester.pump(const Duration(seconds: 30));
    expect(ticks, 2);
    await pump(false);
    await tester.pump(const Duration(seconds: 90));
    expect(ticks, 2);
  });

  testWidgets('each target opens its own page', (WidgetTester tester) async {
    final List<InboxItem> items = <InboxItem>[
      _item('job', 'job', DateTime.utc(2026, 9, 1)),
      _item('agent', 'agent', DateTime.utc(2026, 9, 1)),
      _item('license', 'license', DateTime.utc(2026, 9, 1)),
      _item('none', 'none', DateTime.utc(2026, 9, 1)),
    ];
    final GoRouter router = GoRouter(
      initialLocation: '/inbox',
      routes: <RouteBase>[
        GoRoute(
          path: '/inbox',
          builder: (BuildContext context, GoRouterState state) {
            return Scaffold(
              body: ListView(
                children: <Widget>[
                  for (final InboxItem item in items)
                    ListTile(
                      key: Key('inbox-${item.id}'),
                      title: Text(item.id),
                      onTap: () {
                        final String? location = inboxTargetLocation(
                          item.target,
                        );
                        if (location != null) context.push(location);
                      },
                    ),
                ],
              ),
            );
          },
        ),
        GoRoute(
          path: '/tasks/jobs/:id',
          builder: (BuildContext context, GoRouterState state) =>
              const Text('job-page'),
        ),
        GoRoute(
          path: '/devices/:id/connect',
          builder: (BuildContext context, GoRouterState state) =>
              const Text('connect-page'),
        ),
        GoRoute(
          path: '/me/admin',
          builder: (BuildContext context, GoRouterState state) =>
              const Text('admin-page'),
        ),
      ],
    );
    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.tap(find.byKey(const Key('inbox-job')));
    await tester.pumpAndSettle();
    expect(find.text('job-page'), findsOneWidget);
    router.go('/inbox');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('inbox-agent')));
    await tester.pumpAndSettle();
    expect(find.text('connect-page'), findsOneWidget);
    router.go('/inbox');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('inbox-license')));
    await tester.pumpAndSettle();
    expect(find.text('admin-page'), findsOneWidget);
    router.go('/inbox');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('inbox-none')));
    await tester.pumpAndSettle();
    expect(find.text('none'), findsOneWidget);
  });
}
