import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';

import 'package:redroid_mobile/app.dart';
import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/security/watermark.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';
import 'package:redroid_mobile/features/shell/app_shell.dart';
import 'package:redroid_mobile/features/session/control_page.dart';

void main() {
  test('session permissions come from profile.permissions', () {
    expect(
      permissionsFromSession(<String, Object?>{
        'data': <String, Object?>{
          'profile': <String, Object?>{
            'permissions': <String>[
              'control:app:install',
              'automation:job:view',
            ],
          },
        },
      }),
      <String>{'control:app:install', 'automation:job:view'},
    );
  });

  test('a 0.7 token lists the scopes it lacks', () {
    final Map<String, Object?> root = <String, Object?>{
      'data': <String, Object?>{
        'profile': <String, Object?>{
          'permissions': <String>['control:session:open'],
        },
        'mobileScopesMissing': <String>['automation:job:view', 'agent:run'],
      },
    };
    expect(missingScopesFromSession(root), <String>{
      'automation:job:view',
      'agent:run',
    });
    expect(
      missingScopesFromSession(<String, Object?>{'data': <String, Object?>{}}),
      isEmpty,
    );
  });

  test('missing scopes reach Capabilities and prompt a new sign-in', () async {
    ProviderContainer containerWith(SessionScopes session) {
      final ProviderContainer container = ProviderContainer(
        overrides: <Override>[
          mobileConfigProvider.overrideWith(
            () => _FixedConfig(
              const MobileConfig(
                apiVersion: 2,
                features: <String>{'automation'},
              ),
            ),
          ),
          sessionPermissionsProvider.overrideWith(() => _FixedSession(session)),
        ],
      );
      addTearDown(container.dispose);
      return container;
    }

    final ProviderContainer old = containerWith(
      const SessionScopes(
        granted: <String>{'control:session:open'},
        missing: <String>{'automation:job:view'},
      ),
    );
    await old.read(mobileConfigProvider.future);
    await old.read(sessionPermissionsProvider.future);
    expect(old.read(capabilitiesProvider).promptRelogin, isTrue);
    expect(old.read(capabilitiesProvider).canViewJobs, isFalse);

    final ProviderContainer fresh = containerWith(
      const SessionScopes(
        granted: <String>{'control:session:open', 'automation:job:view'},
      ),
    );
    await fresh.read(mobileConfigProvider.future);
    await fresh.read(sessionPermissionsProvider.future);
    expect(fresh.read(capabilitiesProvider).promptRelogin, isFalse);
    expect(fresh.read(capabilitiesProvider).canViewJobs, isTrue);
  });

  testWidgets('config and session drive tools, tasks, and the watermark', (
    WidgetTester tester,
  ) async {
    final _Platform platform = (await tester.runAsync(
      () => _Platform.start(statusCode: 200),
    ))!;
    addTearDown(platform.close);
    _prepareSurface(tester);

    final _Store store = _Store();
    await _seedProfile(store);
    await tester.pumpWidget(_scope(store, platform));
    await _flush(tester, platform);

    expect(find.text('任务'), findsOneWidget);
    expect(store.values[profileConfigKey('lab')], contains('mobile.tools'));

    final GoRouter router = GoRouter.of(
      tester.element(find.byType(NavigationBar)),
    );
    router.go('/devices/dev-1');
    await tester.pumpAndSettle();
    expect(find.text('安装应用'), findsOneWidget);

    router.go('/devices/dev-1/stream');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.byType(LiveWatermark), findsOneWidget);

    await tester.tap(find.byKey(const Key('coach-skip')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('nav-more')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byKey(const Key('quality-auto')), findsOneWidget);
    await tester.scrollUntilVisible(
      find.byKey(const Key('tool-install')),
      200,
      scrollable: find.byType(Scrollable).last,
    );
    expect(find.byKey(const Key('tool-install')), findsOneWidget);
    expect(find.byKey(const Key('tool-apps')), findsOneWidget);
    await platform.close();
  });

  testWidgets('a missing config hides tools and shows compatibility mode', (
    WidgetTester tester,
  ) async {
    final _Platform platform = (await tester.runAsync(
      () => _Platform.start(statusCode: 404),
    ))!;
    addTearDown(platform.close);
    final _Store store = _Store();
    await _seedProfile(store);
    await tester.pumpWidget(_scope(store, platform));
    await _flush(tester, platform);

    expect(find.text('任务'), findsNothing);
    expect(find.text('安装应用'), findsNothing);
    expect(
      ProviderScope.containerOf(tester.element(find.byType(NavigationBar)))
          .read(capabilitiesProvider)
          .compatibleMode,
      isTrue,
    );

    GoRouter.of(tester.element(find.byType(NavigationBar))).go('/me');
    await tester.pump();
    await _flush(tester, platform);
    expect(find.text('平台版本较旧，部分功能不可用'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 1));
    await _flush(tester, platform);
    await platform.close();
  });

  testWidgets('welcome, login, and lock show the branded name and logo', (
    WidgetTester tester,
  ) async {
    final _Platform platform = (await tester.runAsync(
      () => _Platform.start(statusCode: 200),
    ))!;
    addTearDown(platform.close);
    await tester.pumpWidget(_scope(_Store(), platform));
    await _flush(tester, platform);

    expect(find.text('Acme Cloud'), findsOneWidget);
    expect(find.byKey(const Key('brand-logo')), findsOneWidget);

    final GoRouter router = GoRouter.of(tester.element(find.byType(Scaffold)));
    router.go('/welcome');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('Acme Cloud'), findsOneWidget);

    router.go('/lock');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('Acme Cloud'), findsOneWidget);
    expect(find.byKey(const Key('brand-logo')), findsOneWidget);
    await platform.close();
  });
}

Future<void> _flush(WidgetTester tester, _Platform platform) async {
  for (int attempt = 0; attempt < 6; attempt++) {
    await tester.pump();
    await tester.runAsync(platform.client.drain);
    await tester.pump();
  }
}

Widget _scope(_Store store, _Platform platform) {
  return ProviderScope(
    overrides: [
      secureStoreProvider.overrideWithValue(store),
      httpClientProvider.overrideWithValue(platform.client),
      screenWakeProvider.overrideWithValue(_Wake()),
      orientationLockProvider.overrideWithValue(_Orientation()),
    ],
    child: const RedroidApp(),
  );
}

Future<void> _seedProfile(_Store store) async {
  final ProfileRepository profiles = ProfileRepository(store);
  await profiles.save(<ServerProfile>[
    ServerProfile(
      id: 'lab',
      origin: Uri.parse('https://127.0.0.1'),
      displayName: 'Lab',
      anchorSha256: null,
      addedAt: DateTime.utc(2026, 1, 1),
    ),
  ]);
  await profiles.setActive('lab');
  await store.write(profileTokenKey('lab'), 'token-1');
}

void _prepareSurface(WidgetTester tester) {
  tester.view.physicalSize = const Size(400, 800);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
    SystemChannels.platform,
    (MethodCall call) async => null,
  );
  addTearDown(() {
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      null,
    );
  });
}

class _Platform {
  _Platform(this.isolate, this._stop, this.client);

  final Isolate isolate;
  final SendPort _stop;
  final _Relay client;

  /// The widget binding freezes sockets started in the test zone. The fake
  /// platform therefore runs in its own isolate, and the relay only opens a
  /// real client inside [WidgetTester.runAsync].
  static Future<_Platform> start({required int statusCode}) async {
    final ReceivePort ready = ReceivePort();
    final Isolate isolate = await Isolate.spawn(_serve, <Object>[
      ready.sendPort,
      statusCode,
    ]);
    final List<Object?> message = await ready.first as List<Object?>;
    ready.close();
    final int port = message[0]! as int;
    return _Platform(
      isolate,
      message[1]! as SendPort,
      _Relay(Uri.parse('http://127.0.0.1:$port')),
    );
  }

  var _closed = false;

  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    client.close();
    _stop.send('stop');
    isolate.kill(priority: Isolate.immediate);
  }
}

void _serve(List<Object> message) {
  final SendPort ready = message[0] as SendPort;
  final int statusCode = message[1] as int;
  final ReceivePort control = ReceivePort();
  HttpServer.bind(InternetAddress.loopbackIPv4, 0).then((HttpServer server) {
    ready.send(<Object>[server.port, control.sendPort]);
    control.listen((Object? event) {
      if (event == 'stop') server.close(force: true);
    });
    server.listen((HttpRequest request) {
      final String path = request.uri.path;
      if (request.method == 'POST' &&
          path == '/api/v1/auth/api-token-session') {
        _reply(request, 201, _sessionExchange);
      } else if (path == '/api/v1/mobile/config') {
        _reply(request, statusCode, statusCode == 200 ? _config : '{}');
      } else if (path == '/api/v1/auth/session') {
        _reply(request, 200, _permissions);
      } else if (path == '/api/v1/pool/instances') {
        _reply(request, 200, _instances);
      } else if (path == '/api/v1/control-sessions') {
        _reply(request, 200, '{"data":{"sessions":[]}}');
      } else if (path == '/api/v1/groups') {
        _reply(request, 200, '{"data":{"groups":[]}}');
      } else if (path == '/api/v1/mobile/inbox') {
        _reply(request, 200, '{"data":{"items":[]}}');
      } else if (path == '/api/v1/automation/jobs') {
        _reply(request, 200, '{"data":{"jobs":[]}}');
      } else if (path == '/api/v1/automation/scripts') {
        _reply(request, 200, '{"data":{"scripts":[]}}');
      } else {
        _reply(request, 404, '{}');
      }
    });
  });
}

Future<void> _reply(HttpRequest request, int status, String body) async {
  final List<int> bytes = utf8.encode(body);
  request.response.statusCode = status;
  request.response.headers.contentType = ContentType.json;
  request.response.contentLength = bytes.length;
  request.response.bufferOutput = false;
  request.response.add(bytes);
  await request.response.close();
}

/// The widget binding stubs [HttpClient]. A plain [HttpOverrides] subclass
/// restores the real one for this local server.
class _PassthroughHttp extends HttpOverrides {}

class _Job {
  _Job(this.request);

  final http.Request request;
  final Completer<http.StreamedResponse> done =
      Completer<http.StreamedResponse>();
}

class _Relay extends http.BaseClient {
  _Relay(this._base);

  final Uri _base;
  final List<_Job> _pending = <_Job>[];

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) {
    final String path = request.url.path.isEmpty ? '/' : request.url.path;
    final Uri url = _base.replace(
      path: path,
      query: request.url.hasQuery ? request.url.query : null,
    );
    final http.Request copy = http.Request(request.method, url);
    copy.headers.addAll(request.headers);
    if (request is http.Request) copy.bodyBytes = request.bodyBytes;
    final _Job job = _Job(copy);
    _pending.add(job);
    return job.done.future;
  }

  /// Runs inside [WidgetTester.runAsync], where the real event loop can
  /// finish the socket the widget binding would otherwise freeze.
  Future<void> drain() async {
    while (_pending.isNotEmpty) {
      final _Job job = _pending.removeAt(0);
      final http.Client inner = HttpOverrides.runWithHttpOverrides(
        () => IOClient(HttpClient()),
        _PassthroughHttp(),
      );
      try {
        final http.StreamedResponse response = await inner
            .send(job.request)
            .timeout(const Duration(seconds: 3));
        final List<int> bytes = await response.stream.toBytes().timeout(
          const Duration(seconds: 3),
        );
        if (!job.done.isCompleted) {
          job.done.complete(
            http.StreamedResponse(
              Stream<List<int>>.value(bytes),
              response.statusCode,
              contentLength: bytes.length,
              headers: response.headers,
              request: job.request,
            ),
          );
        }
      } on Object catch (error, stack) {
        if (!job.done.isCompleted) job.done.completeError(error, stack);
      } finally {
        inner.close();
      }
    }
  }

  @override
  void close() {}
}

class _Store implements SecureStore {
  final Map<String, String> values = <String, String>{};

  @override
  Future<void> delete(String key) async {
    values.remove(key);
  }

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async {
    values[key] = value;
  }
}

class _Wake implements ScreenWake {
  @override
  Future<void> enable() async {}

  @override
  Future<void> disable() async {}
}

class _Orientation implements OrientationLock {
  @override
  Future<void> apply(int width, int height) async {}

  @override
  Future<void> restorePortrait() async {}
}

const String _png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const String _config =
    '{"apiVersion":2,"platformVersion":"0.8.0","minAppBuild":0,'
    '"branding":{"productName":"Acme Cloud","primaryColor":"#0F766E",'
    '"logoPngBase64":"$_png"},'
    '"policy":{"requireBiometric":false,"idleLockMinutes":5,'
    '"watermark":true,"blockScreenCapture":false},'
    '"license":{"state":"active","edition":"pro","features":'
    '["mobile","mobile.tools","automation"]},'
    '"releases":{"android":null},"pairing":{"enabled":true}}';

const String _permissions =
    '{"data":{"profile":{"permissions":["control:app:install",'
    '"control:file:upload","control:app:list","control:app:clear-data",'
    '"control:device:reboot","control:url:navigate","automation:job:run",'
    '"automation:job:view","agent:run","system:license:view",'
    '"control:session:release-any","dashboard:view"]}}}';

const String _sessionExchange =
    '{"data":{"sessionToken":"session-token",'
    '"expiresAt":"2099-01-01T00:00:00.000Z",'
    '"profile":{"id":"user-1","username":"ada","displayName":"Ada"}}}';

const String _instances =
    '{"data":{"instances":[{"id":"dev-1","displayName":"QA-03",'
    '"androidRelease":"14","apiLevel":34,'
    '"controller":{"desired":"running","observed":"available",'
    '"publication":"published"},'
    '"stf":{"present":true,"ready":true,"using":false,"ownerLabel":null},'
    '"groups":[],"activeControlSessionId":null}]}}';

class _FixedConfig extends MobileConfigController {
  _FixedConfig(this.value);

  final MobileConfig value;

  @override
  Future<MobileConfig> build() async => value;
}

class _FixedSession extends SessionPermissionsController {
  _FixedSession(this.value);

  final SessionScopes value;

  @override
  Future<SessionScopes> build() async => value;
}
