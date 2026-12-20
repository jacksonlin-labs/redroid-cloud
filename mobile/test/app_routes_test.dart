import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:redroid_mobile/app.dart';
import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/shell/app_shell.dart';

void main() {
  test('every capability getter matches the scope and feature table', () {
    const Capabilities blocked = Capabilities(
      apiVersion: 1,
      features: <String>{'mobile.tools', 'automation', 'agent'},
      scopes: <String>{
        'control:app:install',
        'control:file:upload',
        'control:app:list',
        'control:device:reboot',
        'control:url:navigate',
        'automation:job:run',
        'automation:job:view',
        'agent:run',
        'dashboard:view',
        'control:session:release-any',
      },
    );
    expect(blocked.tools, isFalse);
    expect(blocked.canInstallApk, isFalse);
    expect(blocked.canUploadFile, isFalse);
    expect(blocked.canManageApps, isFalse);
    expect(blocked.canClearAppData, isFalse);
    expect(blocked.canReboot, isFalse);
    expect(blocked.canOpenUrl, isFalse);
    expect(blocked.canRunScripts, isFalse);
    expect(blocked.canViewJobs, isFalse);
    expect(blocked.canRunAgent, isFalse);
    expect(blocked.canViewAdmin, isFalse);
    expect(blocked.canForceRelease, isFalse);

    const Capabilities open = Capabilities(
      apiVersion: 2,
      features: <String>{'mobile.tools', 'automation', 'agent'},
      controlCapabilities: <String>{'apps.clear-data'},
      scopes: <String>{
        'control:app:install',
        'control:file:upload',
        'control:app:list',
        'control:app:clear-data',
        'control:device:reboot',
        'control:url:navigate',
        'automation:job:run',
        'automation:job:view',
        'agent:run',
        'system:license:view',
        'control:session:release-any',
      },
    );
    expect(open.tools, isTrue);
    expect(open.canInstallApk, isTrue);
    expect(open.canUploadFile, isTrue);
    expect(open.canManageApps, isTrue);
    expect(open.canClearAppData, isTrue);
    expect(open.toolTicketCapabilities, contains('apps.clear-data'));
    // A platform that does not list apps.clear-data would reject the whole
    // ticket over it, so the scope alone is not enough.
    final Capabilities olderPlatform = Capabilities(
      apiVersion: 2,
      features: open.features,
      scopes: open.scopes,
    );
    expect(olderPlatform.canClearAppData, isFalse);
    expect(
      olderPlatform.toolTicketCapabilities,
      isNot(contains('apps.clear-data')),
    );
    expect(open.canReboot, isTrue);
    expect(open.canOpenUrl, isTrue);
    expect(open.canRunScripts, isTrue);
    expect(open.canViewJobs, isTrue);
    expect(open.canRunAgent, isTrue);
    expect(open.canViewAdmin, isTrue);
    expect(open.canForceRelease, isTrue);

    const Capabilities missingScope = Capabilities(
      apiVersion: 2,
      features: <String>{'mobile.tools', 'automation', 'agent'},
    );
    expect(missingScope.tools, isTrue);
    expect(missingScope.canInstallApk, isFalse);
    expect(missingScope.canRunScripts, isFalse);
    expect(missingScope.showTasksTab, isTrue);
    expect(missingScope.promptRelogin, isFalse);
    expect(const Capabilities(apiVersion: 2).showTasksTab, isFalse);
    expect(
      const Capabilities(
        apiVersion: 2,
        userPermissions: <String>{'agent:run'},
      ).promptRelogin,
      isTrue,
    );
  });

  test('logged-out visitors stay on public routes and others go to login', () {
    expect(
      authRedirect(loading: true, loggedIn: false, location: '/devices'),
      '/boot',
    );
    expect(
      authRedirect(loading: false, loggedIn: false, location: '/devices'),
      '/welcome',
    );
    expect(
      authRedirect(loading: false, loggedIn: false, location: '/boot'),
      '/welcome',
    );
    expect(
      authRedirect(
        loading: false,
        loggedIn: false,
        hasProfile: true,
        location: '/devices',
      ),
      '/login',
    );
    expect(
      authRedirect(loading: false, loggedIn: false, location: '/welcome'),
      isNull,
    );
    expect(
      authRedirect(loading: false, loggedIn: true, location: '/login'),
      '/devices',
    );
    expect(
      authRedirect(loading: false, loggedIn: true, location: '/inbox'),
      isNull,
    );
  });

  testWidgets('tasks tab stays hidden until automation or agent is licensed', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(_app(const Capabilities()));
    await tester.pumpAndSettle();
    final Finder bar = find.byType(NavigationBar);
    expect(find.descendant(of: bar, matching: find.text('设备')), findsOneWidget);
    expect(find.descendant(of: bar, matching: find.text('消息')), findsOneWidget);
    expect(find.descendant(of: bar, matching: find.text('我的')), findsOneWidget);
    expect(find.text('任务'), findsNothing);

    await tester.pumpWidget(
      _app(const Capabilities(apiVersion: 2, features: <String>{'automation'})),
    );
    await tester.pumpAndSettle();
    expect(find.text('任务'), findsOneWidget);
  });

  testWidgets('shell and placeholder routes open', (WidgetTester tester) async {
    await tester.pumpWidget(
      _app(const Capabilities(apiVersion: 2, features: <String>{'agent'})),
    );
    await tester.pumpAndSettle();
    final GoRouter router = GoRouter.of(
      tester.element(find.byType(NavigationBar)),
    );
    const Map<String, String> routes = <String, String>{
      '/tasks/jobs/job-1': 'route-job',
      '/me/settings': 'route-settings',
      '/me/devices': 'route-devices',
      '/me/servers': 'route-servers',
      '/me/about': 'route-about',
      '/me/admin': 'route-admin',
      '/devices/dev-1': 'route-device',
    };
    for (final MapEntry<String, String> route in routes.entries) {
      router.go(route.key);
      await tester.pumpAndSettle();
      expect(find.byKey(Key(route.value)), findsOneWidget, reason: route.key);
    }
    router.go('/inbox');
    await tester.pumpAndSettle();
    expect(find.text('暂无消息'), findsOneWidget);
    router.go('/tasks');
    await tester.pumpAndSettle();
    expect(find.text('脚本和 Agent 任务会显示在这里'), findsOneWidget);
  });
}

Widget _app(Capabilities capabilities) {
  return ProviderScope(
    overrides: [
      secureStoreProvider.overrideWithValue(_MemoryStore()),
      httpClientProvider.overrideWithValue(
        MockClient((http.Request request) async => http.Response('{}', 500)),
      ),
      authControllerProvider.overrideWith(_SignedIn.new),
      capabilitiesProvider.overrideWithValue(capabilities),
    ],
    child: const RedroidApp(),
  );
}

class _SignedIn extends AuthController {
  @override
  Future<AuthSnapshot> build() async {
    return const AuthSnapshot(
      baseUrl: 'https://192.168.10.144',
      userId: 'user-1',
      username: 'ada',
    );
  }
}

class _MemoryStore implements SecureStore {
  @override
  Future<void> delete(String key) async {}

  @override
  Future<String?> read(String key) async => null;

  @override
  Future<void> write(String key, String value) async {}
}
