final class Capabilities {
  const Capabilities({
    this.scopes = const <String>{},
    this.features = const <String>{},
    this.userPermissions = const <String>{},
    this.controlCapabilities = const <String>{},
    this.apiVersion = 1,
    this.compatibleMode = false,
  });

  final Set<String> scopes;
  final Set<String> features;
  final Set<String> userPermissions;

  /// What the platform can put in a control ticket (`/mobile/config`). An
  /// unknown value makes an older platform reject the whole ticket, so every
  /// capability newer than 2.0 is requested only when it is listed here.
  final Set<String> controlCapabilities;
  final int apiVersion;
  final bool compatibleMode;

  bool get tools => apiVersion >= 2 && features.contains('mobile.tools');

  bool get canInstallApk => tools && scopes.contains('control:app:install');

  bool get canUploadFile => tools && scopes.contains('control:file:upload');

  bool get canManageApps => tools && scopes.contains('control:app:list');

  bool get canClearAppData =>
      canManageApps &&
      scopes.contains('control:app:clear-data') &&
      controlCapabilities.contains('apps.clear-data');

  bool get canReboot => tools && scopes.contains('control:device:reboot');

  bool get canOpenUrl => tools && scopes.contains('control:url:navigate');

  /// Control-ticket capabilities for the tool channel (bridge command →
  /// capability map in apps/redroid-bridge/src/phase4-gateway.ts).
  List<String> get toolTicketCapabilities => <String>[
    if (canManageApps) ...<String>[
      'apps.list',
      'apps.launch',
      'apps.stop',
      'apps.uninstall',
    ],
    if (canClearAppData) 'apps.clear-data',
    if (canInstallApk) 'apps.install',
    if (canReboot) 'device-reboot',
    if (canOpenUrl) 'navigation',
  ];

  bool get canRunScripts =>
      apiVersion >= 2 &&
      features.contains('automation') &&
      scopes.contains('automation:job:run');

  bool get canViewJobs =>
      apiVersion >= 2 &&
      features.contains('automation') &&
      scopes.contains('automation:job:view');

  bool get canCancelJobs =>
      canViewJobs && scopes.contains('automation:job:cancel');

  bool get canRunAgent =>
      apiVersion >= 2 &&
      features.contains('agent') &&
      scopes.contains('agent:run');

  bool get canViewAdmin =>
      apiVersion >= 2 &&
      (scopes.contains('dashboard:view') ||
          scopes.contains('system:license:view'));

  bool get canForceRelease =>
      apiVersion >= 2 && scopes.contains('control:session:release-any');

  bool get showTasksTab =>
      features.contains('automation') || features.contains('agent');

  bool get promptRelogin {
    if (apiVersion < 2) return false;
    for (final String code in _v2Scopes) {
      if (userPermissions.contains(code) && !scopes.contains(code)) {
        return true;
      }
    }
    return false;
  }
}

const List<String> _v2Scopes = <String>[
  'control:app:install',
  'control:file:upload',
  'control:app:list',
  'control:app:clear-data',
  'control:device:reboot',
  'control:url:navigate',
  'automation:job:run',
  'automation:job:view',
  'agent:run',
];
