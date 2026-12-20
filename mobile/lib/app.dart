import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/prefs/profile_prefs.dart';
import 'package:redroid_mobile/core/security/app_lock.dart';
import 'package:redroid_mobile/core/security/secure_screen.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/server/pair_uri.dart';
import 'package:redroid_mobile/core/theme/brand_theme.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/auth/login_page.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/detail/detail_action.dart';
import 'package:redroid_mobile/features/devices/detail/device_detail_page.dart';
import 'package:redroid_mobile/features/devices/devices_page.dart';
import 'package:redroid_mobile/features/me/about_page.dart';
import 'package:redroid_mobile/features/me/contact_page.dart';
import 'package:redroid_mobile/features/me/crash_prompt.dart';
import 'package:redroid_mobile/features/me/diagnostics_page.dart';
import 'package:redroid_mobile/features/me/lock_page.dart';
import 'package:redroid_mobile/features/me/login_devices_page.dart';
import 'package:redroid_mobile/features/me/me_page.dart';
import 'package:redroid_mobile/features/me/password_page.dart';
import 'package:redroid_mobile/features/me/servers_page.dart';
import 'package:redroid_mobile/features/me/settings_page.dart';
import 'package:redroid_mobile/features/me/update/force_update_page.dart';
import 'package:redroid_mobile/features/me/update/update_controller.dart';
import 'package:redroid_mobile/features/onboarding/add_server_page.dart';
import 'package:redroid_mobile/features/onboarding/biometric_sheet.dart';
import 'package:redroid_mobile/features/onboarding/connect_server_page.dart';
import 'package:redroid_mobile/features/onboarding/legal_page.dart';
import 'package:redroid_mobile/features/onboarding/pending_pair.dart';
import 'package:redroid_mobile/features/onboarding/scan_page.dart';
import 'package:redroid_mobile/features/onboarding/welcome_page.dart';
import 'package:redroid_mobile/features/session/connect_page.dart';
import 'package:redroid_mobile/features/session/control_page.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/admin/admin_page.dart';
import 'package:redroid_mobile/features/inbox/inbox_page.dart';
import 'package:redroid_mobile/features/shell/app_shell.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_run_page.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_detail_page.dart';
import 'package:redroid_mobile/features/tasks/jobs/tasks_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

class RedroidApp extends ConsumerStatefulWidget {
  const RedroidApp({super.key});

  @override
  ConsumerState<RedroidApp> createState() => _RedroidAppState();
}

class _RedroidAppState extends ConsumerState<RedroidApp>
    with WidgetsBindingObserver {
  final ValueNotifier<int> _refresh = ValueNotifier<int>(0);
  GoRouter? _router;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (!ref.read(crashPendingProvider)) return;
      final BuildContext? nav =
          _router?.routerDelegate.navigatorKey.currentContext;
      if (nav == null || !nav.mounted) return;
      unawaited(showCrashPrompt(nav));
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _router?.dispose();
    _refresh.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final SessionController session = ref.read(
      sessionControllerProvider.notifier,
    );
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden ||
        state == AppLifecycleState.detached) {
      unawaited(session.background());
      ref.read(appLockProvider.notifier).noteBackground(DateTime.now());
    } else if (state == AppLifecycleState.resumed) {
      unawaited(session.foreground());
      unawaited(_resumeLock());
      ref.invalidate(mobileConfigProvider);
      ref.invalidate(sessionPermissionsProvider);
    }
  }

  /// Everything keyed by the profile (lock, language, appearance, haptics)
  /// needs its id before the first page reads it, not when "Me" first opens.
  Future<void> _signedIn() async {
    final String? id = ref.read(sessionCredentialsProvider).profileId;
    ref.read(activeProfileIdProvider.notifier).select(id);
    final ProfilePrefs prefs = ProfilePrefs(ref.read(secureStoreProvider));
    final String profile = prefProfileId(id);
    final String? language = await prefs.read(profile, 'language');
    final String? appearance = await prefs.read(profile, 'appearance');
    final String? haptics = await prefs.read(profile, 'haptics');
    if (!mounted) return;
    ref.read(localeChoiceProvider.notifier).select(localeForPref(language));
    ref.read(themeChoiceProvider.notifier).select(themeForPref(appearance));
    ref.read(hapticsChoiceProvider.notifier).select(haptics != '0');
    await _armColdLock();
  }

  Future<void> _armColdLock() async {
    // The policy comes with /mobile/config, which is often still loading
    // right after sign-in; deciding before it arrives read "not required"
    // and never locked.
    try {
      await ref.read(mobileConfigProvider.future);
    } on Object catch (error) {
      debugPrint(
        'app lock: config unavailable, using the stored choice: $error',
      );
    }
    if (!mounted) return;
    if (!await _lockOn()) return;
    ref.read(appLockProvider.notifier).lock();
    _refresh.value += 1;
  }

  Future<void> _resumeLock() async {
    ref
        .read(appLockProvider.notifier)
        .noteForeground(
          now: DateTime.now(),
          enabled: await _lockOn(),
          idle: await _lockIdle(),
        );
    _refresh.value += 1;
  }

  Future<bool> _lockOn() {
    return lockEnabled(
      store: ref.read(secureStoreProvider),
      profileId: ref.read(activeProfileIdProvider),
      policy: ref.read(mobilePolicyProvider),
    );
  }

  Future<Duration> _lockIdle() {
    return lockIdle(
      store: ref.read(secureStoreProvider),
      profileId: ref.read(activeProfileIdProvider),
      policy: ref.read(mobilePolicyProvider),
    );
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(authControllerProvider, (
      AsyncValue<AuthSnapshot>? previous,
      AsyncValue<AuthSnapshot> next,
    ) {
      _refresh.value += 1;
      final bool nowIn = next.asData?.value.loggedIn ?? false;
      final bool wasIn = previous?.asData?.value.loggedIn ?? false;
      if (nowIn && !wasIn) unawaited(_signedIn());
      final bool justLoggedIn =
          previous?.asData?.value.submitting == true &&
          (next.asData?.value.loggedIn ?? false);
      if (!justLoggedIn) return;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final BuildContext? nav =
            _router?.routerDelegate.navigatorKey.currentContext;
        if (nav == null || !nav.mounted) return;
        unawaited(
          maybeOfferBiometric(
            nav,
            ref,
            requiredByPolicy: ref.read(mobilePolicyProvider).requireBiometric,
          ),
        );
      });
    });
    ref.listen<MobilePolicy>(mobilePolicyProvider, (
      MobilePolicy? previous,
      MobilePolicy next,
    ) {
      // An administrator requiring biometrics takes effect now, not at the
      // next cold start.
      final bool signedIn =
          ref.read(authControllerProvider).asData?.value.loggedIn ?? false;
      if (signedIn &&
          next.requireBiometric &&
          !(previous?.requireBiometric ?? false)) {
        ref.read(appLockProvider.notifier).lock();
        _refresh.value += 1;
      }
      // Both ways: turning the policy off used to leave FLAG_SECURE on until
      // the App restarted.
      if (next.blockScreenCapture == (previous?.blockScreenCapture ?? false)) {
        return;
      }
      unawaited(SecureScreen.setSecure(next.blockScreenCapture));
      if (!next.blockScreenCapture) {
        ref.read(screenCapturedProvider.notifier).update(false);
        return;
      }
      SecureScreen.listen((bool captured) {
        ref.read(screenCapturedProvider.notifier).update(captured);
      });
    });
    ref.listen<bool>(updateRequiredProvider, (bool? previous, bool next) {
      _refresh.value += 1;
    });
    ref.listen<bool>(appLockProvider, (bool? previous, bool next) {
      _refresh.value += 1;
    });
    final GoRouter router = _router ??= GoRouter(
      initialLocation: '/boot',
      refreshListenable: _refresh,
      redirect: (BuildContext context, GoRouterState state) {
        final String? paired = locationForPairLink(state.uri);
        if (paired == '/connect-server') {
          final Uri link = state.uri;
          final PairParse parsed = parsePairUri(
            link.scheme == 'rcloud'
                ? link.toString()
                : 'rcloud://pair?${link.query}',
          );
          if (parsed is PairUri) {
            ref.read(pendingPairProvider.notifier).remember(parsed);
          }
          return paired;
        }
        if (paired != null) return paired;
        final AsyncValue<AuthSnapshot> auth = ref.read(authControllerProvider);
        return authRedirect(
          loading: auth.isLoading,
          loggedIn: auth.asData?.value.loggedIn ?? false,
          hasProfile: auth.asData?.value.hasProfile ?? false,
          location: state.matchedLocation,
          locked: ref.read(appLockProvider),
          updateRequired: ref.read(updateRequiredProvider),
        );
      },
      routes: <RouteBase>[
        GoRoute(
          path: '/boot',
          builder: (BuildContext context, GoRouterState state) =>
              const BootPage(),
        ),
        GoRoute(
          path: '/login',
          builder: (BuildContext context, GoRouterState state) =>
              const LoginPage(),
        ),
        GoRoute(
          path: '/welcome',
          builder: (BuildContext context, GoRouterState state) =>
              const WelcomePage(),
        ),
        GoRoute(
          path: '/scan',
          builder: (BuildContext context, GoRouterState state) =>
              const ScanPage(),
        ),
        GoRoute(
          path: '/add-server',
          builder: (BuildContext context, GoRouterState state) =>
              const AddServerPage(),
        ),
        GoRoute(
          path: '/connect-server',
          builder: (BuildContext context, GoRouterState state) =>
              const ConnectServerPage(),
        ),
        GoRoute(
          path: '/legal/:kind',
          builder: (BuildContext context, GoRouterState state) =>
              LegalPage(kind: state.pathParameters['kind'] ?? 'terms'),
        ),
        GoRoute(
          path: '/lock',
          builder: (BuildContext context, GoRouterState state) =>
              const LockPage(),
        ),
        GoRoute(
          path: '/force-update',
          builder: (BuildContext context, GoRouterState state) =>
              ForceUpdatePage(
                optional: state.uri.queryParameters['optional'] == '1',
              ),
        ),
        GoRoute(
          path: '/devices/:id/connect',
          builder: (BuildContext context, GoRouterState state) {
            return ConnectPage(
              instanceId: _instanceId(state),
              tool: QuickAction.parse(state.uri.queryParameters['tool']),
            );
          },
        ),
        GoRoute(
          path: '/devices/:id/stream',
          builder: (BuildContext context, GoRouterState state) {
            return ControlPage(
              instanceId: _instanceId(state),
              tool: QuickAction.parse(state.uri.queryParameters['tool']),
            );
          },
        ),
        StatefulShellRoute.indexedStack(
          builder:
              (
                BuildContext context,
                GoRouterState state,
                StatefulNavigationShell navigationShell,
              ) {
                return AppShell(navigationShell: navigationShell);
              },
          branches: <StatefulShellBranch>[
            StatefulShellBranch(
              routes: <RouteBase>[
                GoRoute(
                  path: '/devices',
                  builder: (BuildContext context, GoRouterState state) =>
                      const DevicesPage(),
                  routes: <RouteBase>[
                    GoRoute(
                      path: ':id',
                      builder: (BuildContext context, GoRouterState state) =>
                          DeviceDetailPage(
                            instanceId: state.pathParameters['id'] ?? '',
                          ),
                    ),
                  ],
                ),
              ],
            ),
            StatefulShellBranch(
              routes: <RouteBase>[
                GoRoute(
                  path: '/tasks',
                  builder: (BuildContext context, GoRouterState state) {
                    return const TasksPage();
                  },
                  routes: <RouteBase>[
                    GoRoute(
                      path: 'jobs/:id',
                      builder: (BuildContext context, GoRouterState state) =>
                          JobDetailPage(
                            jobId: state.pathParameters['id'] ?? '',
                          ),
                    ),
                    GoRoute(
                      path: 'agents/:id',
                      builder: (BuildContext context, GoRouterState state) =>
                          AgentRunPage(runId: state.pathParameters['id'] ?? ''),
                    ),
                  ],
                ),
              ],
            ),
            StatefulShellBranch(
              routes: <RouteBase>[
                GoRoute(
                  path: '/inbox',
                  builder: (BuildContext context, GoRouterState state) {
                    return const InboxPage();
                  },
                ),
              ],
            ),
            StatefulShellBranch(
              routes: <RouteBase>[
                GoRoute(
                  path: '/me',
                  builder: (BuildContext context, GoRouterState state) =>
                      const MePage(),
                  routes: <RouteBase>[
                    GoRoute(
                      path: 'settings',
                      builder: (BuildContext context, GoRouterState state) =>
                          const SettingsPage(),
                    ),
                    GoRoute(
                      path: 'devices',
                      builder: (BuildContext context, GoRouterState state) =>
                          const LoginDevicesPage(),
                    ),
                    GoRoute(
                      path: 'servers',
                      builder: (BuildContext context, GoRouterState state) =>
                          const ServersPage(),
                    ),
                    GoRoute(
                      path: 'about',
                      builder: (BuildContext context, GoRouterState state) =>
                          const AboutPage(),
                    ),
                    GoRoute(
                      path: 'password',
                      builder: (BuildContext context, GoRouterState state) =>
                          const PasswordPage(),
                    ),
                    GoRoute(
                      path: 'diagnostics',
                      builder: (BuildContext context, GoRouterState state) =>
                          const DiagnosticsPage(),
                    ),
                    GoRoute(
                      path: 'contact',
                      builder: (BuildContext context, GoRouterState state) =>
                          const ContactPage(),
                    ),
                    GoRoute(
                      path: 'admin',
                      builder: (BuildContext context, GoRouterState state) =>
                          const AdminPage(),
                    ),
                  ],
                ),
              ],
            ),
          ],
        ),
      ],
    );
    final BrandTheme brand = BrandTheme.fromConfig(
      ref.watch(mobileConfigProvider).asData?.value.branding,
    );
    return MaterialApp.router(
      onGenerateTitle: (BuildContext context) {
        return AppLocalizations.of(context).appTitle;
      },
      theme: brand.theme(Brightness.light),
      darkTheme: brand.theme(Brightness.dark),
      themeMode: ref.watch(themeChoiceProvider),
      locale: ref.watch(localeChoiceProvider),
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const <LocalizationsDelegate<Object>>[
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      builder: (BuildContext context, Widget? child) {
        L10n.active = AppLocalizations.of(context);
        // Draw under transparent system bars; icons follow the theme. The
        // control page switches to immersive mode on its own.
        final bool dark = Theme.of(context).brightness == Brightness.dark;
        return AnnotatedRegion<SystemUiOverlayStyle>(
          value: (dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark)
              .copyWith(
                statusBarColor: Colors.transparent,
                systemNavigationBarColor: Colors.transparent,
                systemNavigationBarContrastEnforced: false,
              ),
          child: child ?? const SizedBox.shrink(),
        );
      },
      routerConfig: router,
    );
  }
}

String _instanceId(GoRouterState state) {
  final String? id = state.pathParameters['id'];
  if (id == null || id.isEmpty) {
    throw StateError('device route is missing an instance id');
  }
  return id;
}

const Set<String> publicLocations = <String>{
  '/boot',
  '/login',
  '/welcome',
  '/scan',
  '/add-server',
  '/connect-server',
  '/lock',
  '/force-update',
};

String? authRedirect({
  required bool loading,
  required bool loggedIn,
  required String location,
  bool hasProfile = false,
  bool locked = false,
  bool updateRequired = false,
}) {
  if (loading) return location == '/boot' ? null : '/boot';
  if (updateRequired) {
    return location == '/force-update' ? null : '/force-update';
  }
  if (!loggedIn) {
    final String gate = hasProfile ? '/login' : '/welcome';
    if (location == '/boot') return gate;
    if (location.startsWith('/legal/')) return null;
    return publicLocations.contains(location) ? null : gate;
  }
  if (locked) return location == '/lock' ? null : '/lock';
  if (location == '/lock') return '/devices';
  if (location == '/login' || location == '/boot' || location == '/welcome') {
    return '/devices';
  }
  return null;
}
