// ignore: unused_import
import 'package:intl/intl.dart' as intl;

import 'app_localizations.dart';

// ignore_for_file: type=lint

/// The translations for English (`en`).
class AppLocalizationsEn extends AppLocalizations {
  AppLocalizationsEn([String locale = 'en']) : super(locale);

  @override
  String get appTitle => 'Cloud phone';

  @override
  String get loginPlatformAddress => 'Server address';

  @override
  String get loginRestoreDefault => 'Restore default';

  @override
  String get loginUsername => 'Account';

  @override
  String get loginPassword => 'Password';

  @override
  String get loginSubmit => 'Sign in';

  @override
  String get loginShowPassword => 'Show password';

  @override
  String get loginHidePassword => 'Hide password';

  @override
  String get loginAddressInvalid => 'Server address must be https';

  @override
  String get devicesTitle => 'Devices';

  @override
  String get devicesSearch => 'Search devices';

  @override
  String get logoutNotRevoked =>
      'Signed out on this phone. The platform did not revoke this sign-in; remove it under Signed-in devices in the web console.';

  @override
  String get devicesLogout => 'Sign out';

  @override
  String get devicesEmptyTitle => 'No cloud phones assigned to you';

  @override
  String get devicesEmptyBody => 'Ask an administrator to assign a device';

  @override
  String get devicesRetry => 'Retry';

  @override
  String get devicesLoading => 'Loading cloud phones';

  @override
  String get devicesRestoring => 'Restoring session';

  @override
  String get deviceIdle => 'Idle';

  @override
  String deviceAndroidIdle(String release) {
    return 'Android $release · Idle';
  }

  @override
  String deviceOccupied(String user) {
    return 'In use by $user';
  }

  @override
  String get deviceOccupiedUnknown => 'In use by someone else';

  @override
  String get deviceStopped => 'Stopped';

  @override
  String get deviceSelfElsewhere => 'You are using this on another device';

  @override
  String get deviceReleaseElsewhere =>
      'You are using this device on another terminal. Release it and connect here?';

  @override
  String get deviceReleaseElsewhereAck => 'Cancel';

  @override
  String get deviceReleaseAndConnect => 'Release and connect';

  @override
  String get deviceSelfHere => 'In use here';

  @override
  String get connectAcquire => 'Taking control';

  @override
  String get connectNegotiate => 'Connecting';

  @override
  String get connectWait => 'Waiting for picture';

  @override
  String get connectRetry => 'Retry';

  @override
  String get connectBack => 'Back to list';

  @override
  String connectReconnecting(int attempt) {
    return 'Unstable network, reconnecting ($attempt/3)';
  }

  @override
  String get connectHeld => 'Disconnected, control kept';

  @override
  String get connectContinue => 'Continue';

  @override
  String streamFirstFrame(int milliseconds) {
    return 'First frame $milliseconds ms';
  }

  @override
  String get navKeyboard => 'Keyboard';

  @override
  String get navBack => 'Back';

  @override
  String get navHome => 'Home';

  @override
  String get navRecents => 'Recents';

  @override
  String get navMore => 'Tools';

  @override
  String get qualitySmooth => 'Smooth';

  @override
  String get qualityStandard => 'Standard';

  @override
  String get qualityHigh => 'High';

  @override
  String qualityAuto(String profile) {
    return 'Auto · $profile';
  }

  @override
  String get qualityAutomatic => 'Auto';

  @override
  String get switchDevice => 'Switch device';

  @override
  String switchConfirm(String current, String target) {
    return 'Release $current and connect to $target?';
  }

  @override
  String get switchEmpty => 'No device is available to switch to';

  @override
  String get toolScreenshot => 'Screenshot';

  @override
  String get toolClipboard => 'Clipboard';

  @override
  String get toolLink => 'Open link';

  @override
  String get toolLinkHint => 'https://';

  @override
  String get toolReboot => 'Reboot';

  @override
  String get toolRebootBody => 'Reboot this cloud phone?';

  @override
  String get toolRebootConfirm => 'Reboot';

  @override
  String get toolChannelClosed => 'Tool channel closed. Tap to retry';

  @override
  String get toolPasteLocal =>
      'Paste this phone\'s clipboard to the cloud phone';

  @override
  String get toolClipboardEmpty => 'No cloud clipboard items yet';

  @override
  String get toolCopy => 'Copy';

  @override
  String toolUploadPercent(int percent) {
    return 'Uploading $percent%';
  }

  @override
  String toolSavedTo(String path) {
    return 'Saved to $path';
  }

  @override
  String get toolInstall => 'Install';

  @override
  String get toolUpload => 'Upload';

  @override
  String get toolApps => 'Apps';

  @override
  String get toolLaunch => 'Launch';

  @override
  String get toolStop => 'Stop';

  @override
  String get toolUninstall => 'Uninstall';

  @override
  String toolUninstallBody(String name) {
    return 'Uninstall $name?';
  }

  @override
  String get toolClearData => 'Clear data';

  @override
  String toolClearTitle(String name) {
    return 'Clear data for $name?';
  }

  @override
  String get toolClearConsequence =>
      'The app goes back to a fresh install: accounts, settings and cache are deleted. This cannot be undone';

  @override
  String get toolUninstallConsequence =>
      'The app and its data are removed from the cloud phone';

  @override
  String toolLaunched(String name) {
    return 'Opened $name';
  }

  @override
  String toolStopped(String name) {
    return 'Stopped $name';
  }

  @override
  String toolCleared(String name) {
    return 'Cleared data for $name';
  }

  @override
  String toolUninstalled(String name) {
    return 'Uninstalled $name';
  }

  @override
  String toolAppCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count apps',
      one: '1 app',
    );
    return '$_temp0';
  }

  @override
  String get toolAppSearch => 'Search apps';

  @override
  String get toolAppsEmpty => 'No apps installed on this cloud phone yet';

  @override
  String get moreSound => 'Sound';

  @override
  String get moreVolumeUp => 'Volume up';

  @override
  String get moreVolumeDown => 'Volume down';

  @override
  String get morePower => 'Power';

  @override
  String get morePaste => 'Paste to cloud phone';

  @override
  String get moreDebug => 'Debug panel';

  @override
  String get moreDisconnect => 'Disconnect';

  @override
  String get moreRelease => 'Release device';

  @override
  String get moreReleaseBody =>
      'After release, others can use this cloud phone';

  @override
  String get moreReleaseConfirm => 'Release';

  @override
  String get moreCancel => 'Cancel';

  @override
  String controlRevoked(String reason) {
    return 'Control was revoked: $reason';
  }

  @override
  String debugFirstFrameFromTap(int milliseconds) {
    return 'First frame (from tap) $milliseconds ms';
  }

  @override
  String debugRtt(int p50, int p95) {
    return 'RTT $p50/$p95';
  }

  @override
  String debugVideo(int width, int height, int fps, int kbps, int target) {
    return 'Video $width×$height ${fps}fps ${kbps}kbps (target ${target}kbps)';
  }

  @override
  String debugLoss(int count) {
    return 'Loss $count';
  }

  @override
  String debugJitter(int milliseconds) {
    return 'jitter ${milliseconds}ms';
  }

  @override
  String debugDecoder(String name) {
    return 'Decoder $name';
  }

  @override
  String debugEpoch(int epoch) {
    return 'epoch $epoch';
  }

  @override
  String get debugCopy => 'Copy';

  @override
  String statusDelay(int milliseconds) {
    return '${milliseconds}ms';
  }

  @override
  String get qualitySwitching => 'Switching quality';

  @override
  String get apiInvalidCredentials => 'Wrong account or password';

  @override
  String get apiPasswordChangeRequired =>
      'Change your password in the web console first';

  @override
  String get apiNotPermitted => 'This account cannot control devices remotely';

  @override
  String apiDeviceOccupied(String user) {
    return 'In use by $user';
  }

  @override
  String get apiDeviceOccupiedUnknown => 'In use by someone else';

  @override
  String get apiJobActive => 'An automation job is running. Try again later.';

  @override
  String get apiCapabilityUnsupported =>
      'This device cannot be controlled from a phone';

  @override
  String get apiCapacityExhausted => 'Too many connections. Try again later.';

  @override
  String get apiStreamTimeout => 'The picture timed out. Try again.';

  @override
  String get apiDeviceUnavailable => 'The device is stopped or offline';

  @override
  String get apiReleased => 'Control released';

  @override
  String get apiHoldExpired =>
      'Disconnected for over 90 seconds. Control was released.';

  @override
  String get apiReconnectExhausted =>
      'The network is unstable and reconnect failed. Connect again.';

  @override
  String get apiScrcpyExited => 'The picture service stopped. Connect again.';

  @override
  String get apiBackpressure =>
      'The network is congested and the connection closed. Connect again.';

  @override
  String get apiGatewayShutdown =>
      'The service is updating. Connect again later.';

  @override
  String get apiRevoked => 'An administrator revoked control';

  @override
  String apiUnknown(String code) {
    return 'Something went wrong ($code). Try again.';
  }

  @override
  String get apiTlsUntrusted =>
      'The server certificate is not trusted. Reinstall the internal build.';

  @override
  String get apiUnreachable =>
      'Cannot reach the server. Check that the phone and the server are on the same network.';

  @override
  String get tabDevices => 'Devices';

  @override
  String get tabTasks => 'Tasks';

  @override
  String get tabInbox => 'Inbox';

  @override
  String get tabMe => 'Me';

  @override
  String get tasksEmptyBody => 'Scripts and agent tasks show up here';

  @override
  String get taskActive => 'Active';

  @override
  String get taskEnded => 'Finished';

  @override
  String get taskQueued => 'Queued';

  @override
  String get taskRunning => 'Running';

  @override
  String get taskPartial => 'Partial';

  @override
  String get taskSucceeded => 'Succeeded';

  @override
  String get taskFailed => 'Failed';

  @override
  String get taskCancelled => 'Cancelled';

  @override
  String taskRunCount(int count) {
    return 'Run ($count)';
  }

  @override
  String get taskTakeover => 'Take over';

  @override
  String get taskNeedsTakeover => 'Needs takeover';

  @override
  String get inboxEmptyBody => 'Job results and announcements show up here';

  @override
  String get inboxEmpty => 'No messages';

  @override
  String get inboxJobFinished => 'Job finished';

  @override
  String get inboxAgentTakeover => 'Needs takeover';

  @override
  String get inboxAgentFinished => 'Agent task finished';

  @override
  String get inboxLicenseExpiring => 'License expiring';

  @override
  String get inboxLicenseGrace => 'License in grace';

  @override
  String get inboxLicenseExpired => 'License expired';

  @override
  String get meEmptyBody => 'Account, security, and about show up here';

  @override
  String get reloginForFeatures => 'Sign in again to enable new features';

  @override
  String get placeholderTitle => 'Coming soon';

  @override
  String get trustFingerprintMismatch =>
      'The certificate fingerprint does not match. Connection stopped. Confirm the QR code comes from your platform.';

  @override
  String get welcomeBody => 'Use your company\'s cloud phones';

  @override
  String get scanPair => 'Scan to connect';

  @override
  String get addServerManually => 'Add a server manually';

  @override
  String get consentLead => 'I have read and agree to the';

  @override
  String get consentAnd => 'and';

  @override
  String get termsTitle => 'Terms';

  @override
  String get privacyTitle => 'Privacy Policy';

  @override
  String get scanHint => 'Scan the QR code on the web console';

  @override
  String get cameraRequired => 'Camera access is required to scan';

  @override
  String get openSettings => 'Open Settings';

  @override
  String get notPairQr => 'This is not a pairing QR code';

  @override
  String get qrUnsupported =>
      'This QR code version is not supported. Update the app.';

  @override
  String get qrMalformed => 'This QR code is incomplete. Scan it again.';

  @override
  String get connectVerify => 'Check certificate';

  @override
  String get connectLogin => 'Sign in';

  @override
  String get connectDone => 'Done';

  @override
  String get rescan => 'Scan again';

  @override
  String get goBack => 'Back';

  @override
  String get nextStep => 'Next';

  @override
  String get fingerprintTitle => 'Check the certificate fingerprint';

  @override
  String get fingerprintBody =>
      'Ask an administrator to confirm this fingerprint matches System, then Mobile, on the web console.';

  @override
  String get fingerprintMatch => 'Matches, continue';

  @override
  String get fingerprintReject => 'Does not match';

  @override
  String get setNewPassword => 'Set a new password';

  @override
  String get newPassword => 'New password';

  @override
  String get confirmPassword => 'Confirm password';

  @override
  String get firstLoginPassword => 'Set a new password to finish signing in';

  @override
  String get passwordTooShort => 'Use at least 8 characters';

  @override
  String get passwordMismatch => 'The passwords do not match';

  @override
  String get passwordUnchanged => 'The new password must be different';

  @override
  String biometricTitle(String product) {
    return 'Unlock $product with Face ID?';
  }

  @override
  String get biometricEnable => 'Turn on';

  @override
  String get biometricLater => 'Not now';

  @override
  String get biometricRequired => 'Your administrator requires this';

  @override
  String get apiPairingInvalid =>
      'This QR code has expired. Generate a new one on the web console.';

  @override
  String get apiTrustUnavailable =>
      'The server has no certificate configured. Contact an administrator.';

  @override
  String get meAccount => 'Account and security';

  @override
  String get meChangePassword => 'Change password';

  @override
  String get meLoginDevices => 'Signed-in devices';

  @override
  String get meAppLock => 'App lock';

  @override
  String get meIdleLock => 'Lock after idle';

  @override
  String meIdleMinutes(int minutes) {
    return '$minutes min';
  }

  @override
  String get mePrefs => 'Preferences';

  @override
  String get meQuality => 'Default quality';

  @override
  String get meNavMode => 'Navigation';

  @override
  String get meNavBar => 'Bar';

  @override
  String get meNavSide => 'Side';

  @override
  String get meNavBall => 'Bubble';

  @override
  String get meNavImmersive => 'Immersive';

  @override
  String get meHaptics => 'Haptics';

  @override
  String get meLanguage => 'Language';

  @override
  String get meFollowSystem => 'System';

  @override
  String get languageNameZh => 'Chinese';

  @override
  String get meAppearance => 'Appearance';

  @override
  String get meAppearanceLight => 'Light';

  @override
  String get meAppearanceDark => 'Dark';

  @override
  String get meSupport => 'Support';

  @override
  String get meDiagnostics => 'Upload diagnostics';

  @override
  String get meDiagnosticsNote => 'Note';

  @override
  String get meDiagnosticsSend => 'Upload';

  @override
  String get meDiagnosticsShare => 'Share';

  @override
  String get meDiagnosticsSent => 'Diagnostics uploaded';

  @override
  String get meDiagnosticsTooBig =>
      'The package is larger than 5 MB. Contact an administrator.';

  @override
  String get meContact => 'Contact support';

  @override
  String get meContactBody => 'Contact your administrator';

  @override
  String get meAbout => 'About';

  @override
  String get meServers => 'Servers';

  @override
  String get meAddServer => 'Add a server';

  @override
  String get meAdmin => 'Admin overview';

  @override
  String get adminInstances => 'Instances';

  @override
  String get adminMobile => 'Mobile devices';

  @override
  String get adminForceRelease => 'Force release';

  @override
  String get adminForceBody =>
      'Force-release this session? The other side disconnects now.';

  @override
  String get compatiblePlatform =>
      'This platform is older, so some features are unavailable';

  @override
  String get meThisDevice => 'This device';

  @override
  String get meRevoke => 'Revoke';

  @override
  String get meNoDevices => 'No other signed-in devices';

  @override
  String get meDeleteServer => 'The server you are using cannot be removed';

  @override
  String get mePlatformVersion => 'Platform';

  @override
  String get meLicense => 'License';

  @override
  String get meCheckUpdate => 'Check for updates';

  @override
  String get meUpToDate => 'You are up to date';

  @override
  String get meOpenSource => 'Open-source licenses';

  @override
  String get mePasswordChanged => 'Password updated';

  @override
  String get meCrashTitle => 'The app closed unexpectedly';

  @override
  String get meCrashBody => 'Upload a diagnostics package?';

  @override
  String get meCrashUpload => 'Upload';

  @override
  String get meCrashSkip => 'Not now';

  @override
  String get lockUnlock => 'Unlock';

  @override
  String get lockReason => 'Unlock to keep using the cloud phone';

  @override
  String get screenCaptured =>
      'The picture is hidden while the screen is recorded';

  @override
  String forceUpdateTitle(String version) {
    return 'Update to $version to keep using the app';
  }

  @override
  String get forceUpdateAction => 'Update';

  @override
  String get forceUpdateTestFlight => 'Open TestFlight';

  @override
  String get updateChecksumFailed =>
      'The update file failed its check. Try again.';

  @override
  String get filterAll => 'All';

  @override
  String get filterIdle => 'Idle';

  @override
  String get filterMine => 'Mine';

  @override
  String get filterElsewhere => 'Other device';

  @override
  String get filterBusy => 'In use';

  @override
  String get filterStopped => 'Stopped';

  @override
  String get filterOffline => 'Offline';

  @override
  String get filterEmpty => 'Nothing matches';

  @override
  String get filterClear => 'Clear filters';

  @override
  String get groupAll => 'All groups';

  @override
  String get pinDevice => 'Add to favorites';

  @override
  String get unpinDevice => 'Remove from favorites';

  @override
  String get renameDevice => 'Set alias';

  @override
  String get saveAlias => 'Save';

  @override
  String get detailConnect => 'Connect';

  @override
  String get detailResume => 'Continue';

  @override
  String detailInUse(String user) {
    return '$user is using it';
  }

  @override
  String get detailQuick => 'Shortcuts';

  @override
  String get detailInstall => 'Install app';

  @override
  String get detailUpload => 'Upload file';

  @override
  String get detailApps => 'Apps';

  @override
  String get detailReboot => 'Restart';

  @override
  String get detailInfo => 'Info';

  @override
  String get detailAndroid => 'Android';

  @override
  String get detailSpec => 'Spec';

  @override
  String get detailResolution => 'Resolution';

  @override
  String get detailGroups => 'Groups';

  @override
  String get detailInstance => 'Instance ID';

  @override
  String get detailUptime => 'Uptime';

  @override
  String get detailSession => 'Session';

  @override
  String get detailRelease => 'Release';

  @override
  String get detailMissing => '—';

  @override
  String get connectCaption => 'LAN · Auto quality';

  @override
  String get coachNav => 'The bar is the cloud phone navigation';

  @override
  String get coachTools => 'More tools are here';

  @override
  String get coachStatus => 'Tap the top of the screen for the status';

  @override
  String get coachSkip => 'Skip';

  @override
  String get coachNext => 'Next';

  @override
  String deviceCount(int count) {
    return '$count devices';
  }

  @override
  String get viewCards => 'Card view';

  @override
  String get viewGrid => 'Grid view';

  @override
  String get sectionPinned => 'Favorites';

  @override
  String get sectionAllDevices => 'All devices';

  @override
  String get deviceDetails => 'View details';

  @override
  String deviceLastUsed(String when) {
    return 'Last used $when';
  }

  @override
  String get timeJustNow => 'just now';

  @override
  String timeMinutesAgo(int minutes) {
    return '$minutes min ago';
  }

  @override
  String timeYesterday(String time) {
    return 'yesterday $time';
  }

  @override
  String timeMonthDay(int month, int day) {
    return '$month/$day';
  }

  @override
  String get filterGroup => 'Group';

  @override
  String get reloginAction => 'Sign in again';

  @override
  String get reloginBody =>
      'Your sign-in predates this version, so tools, tasks and admin are off';

  @override
  String get deviceReleaseMine => 'Release';

  @override
  String get loginTitle => 'Sign in';

  @override
  String get loginSubtitle => 'Use your company platform account';

  @override
  String get loginForgot =>
      'Forgot your password? Ask an administrator to reset it';

  @override
  String get loginOtherServer => 'Use another server';

  @override
  String get meTitle => 'Me';

  @override
  String get meSwitchServer => 'Switch';

  @override
  String get meAdminSummary => 'License, capacity and active sessions';

  @override
  String get toolCopied => 'Copied';

  @override
  String get apiBadResponse =>
      'The server replied with data this App cannot read. Check the platform version.';

  @override
  String biometricTitleAndroid(String product) {
    return 'Unlock $product with your fingerprint?';
  }

  @override
  String get coachDone => 'Got it';

  @override
  String coachStep(int step, int total) {
    return '$step/$total';
  }

  @override
  String get moreDisconnectHint => 'Keeps control for 90 s';

  @override
  String get toolQuality => 'Quality';

  @override
  String get connectBackToList => 'Back to devices';

  @override
  String get toolInstalling => 'Installing…';

  @override
  String get toolInstalled => 'Installed';

  @override
  String toolFailed(String reason) {
    return 'Failed: $reason';
  }

  @override
  String get toolRebooting =>
      'The cloud phone is restarting. Connect again in about a minute.';

  @override
  String jobStarted(int count) {
    return 'Started on $count device(s)';
  }

  @override
  String get inboxToday => 'Today';

  @override
  String get inboxYesterday => 'Yesterday';

  @override
  String get inboxEarlier => 'Earlier';

  @override
  String get adminLicense => 'License';

  @override
  String get adminCapacity => 'Host capacity';

  @override
  String get adminSessions => 'Active sessions';

  @override
  String get adminNoSessions => 'No one is using a device';

  @override
  String get adminCpu => 'CPU';

  @override
  String get adminMemory => 'Memory';

  @override
  String get adminDisk => 'Disk';

  @override
  String adminCores(String used, String total) {
    return '$used / $total cores';
  }

  @override
  String adminGb(String used, String total) {
    return '$used / $total GB';
  }

  @override
  String adminCount(int used, int total) {
    return '$used / $total';
  }

  @override
  String adminExpires(String date) {
    return 'Expires $date';
  }

  @override
  String get adminNoExpiry => 'No expiry';

  @override
  String get adminEditionStandard => 'Standard';

  @override
  String get adminEditionProfessional => 'Professional';

  @override
  String get adminEditionEnterprise => 'Enterprise';

  @override
  String get adminUnlicensed => 'Not licensed';

  @override
  String get adminStateValid => 'Valid';

  @override
  String get adminStateExpiring => 'Expiring';

  @override
  String get adminStateGrace => 'Grace period';

  @override
  String get adminStateExpired => 'Expired';

  @override
  String get adminStateInvalid => 'Invalid';

  @override
  String adminSessionYou(String duration) {
    return 'You · $duration';
  }

  @override
  String adminSessionOther(String duration) {
    return 'Another user · $duration';
  }

  @override
  String adminMinutes(int minutes) {
    return '$minutes min';
  }

  @override
  String adminHours(int hours, int minutes) {
    return '$hours h $minutes min';
  }

  @override
  String get adminReleased => 'Released';

  @override
  String get taskNew => 'New';

  @override
  String get taskNewScript => 'Run script';

  @override
  String get taskNewAgent => 'Agent task';

  @override
  String get taskEmptyActive => 'Nothing is running';

  @override
  String get taskEmptyEnded => 'No finished tasks yet';

  @override
  String taskDevices(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count devices',
      one: '1 device',
    );
    return '$_temp0';
  }

  @override
  String taskOkCount(int count) {
    return '$count succeeded';
  }

  @override
  String taskFailedCount(int count) {
    return '$count failed';
  }

  @override
  String taskCancelledCount(int count) {
    return '$count cancelled';
  }

  @override
  String taskPendingCount(int count) {
    return '$count waiting';
  }

  @override
  String taskRunningCount(int count) {
    return '$count running';
  }

  @override
  String get taskScriptJob => 'Script job';

  @override
  String get taskBudgetExhausted => 'Budget used up';

  @override
  String get jobActionInstall => 'Install app';

  @override
  String get jobActionUninstall => 'Uninstall app';

  @override
  String get jobActionLaunch => 'Open app';

  @override
  String get jobActionStop => 'Stop app';

  @override
  String get jobActionFilePush => 'Push file';

  @override
  String get jobActionSettings => 'Change setting';

  @override
  String get jobActionScreenshot => 'Screenshot';

  @override
  String get jobActionReboot => 'Reboot';

  @override
  String get jobDevices => 'Devices';

  @override
  String get jobCancel => 'Cancel job';

  @override
  String get jobCancelTitle => 'Cancel this job?';

  @override
  String get jobCancelBody =>
      'Devices that have not started will not run; running ones stop after the current step';

  @override
  String get jobCancelDone => 'Job cancelled';

  @override
  String jobStartedAt(String time) {
    return 'Started $time';
  }

  @override
  String get jobNotStarted => 'Not started';

  @override
  String get jobLoadFailed => 'Could not load the job';

  @override
  String durationSeconds(int seconds) {
    return '${seconds}s';
  }

  @override
  String durationMinutes(int minutes, int seconds) {
    return '${minutes}m ${seconds}s';
  }

  @override
  String get taskErrDeviceBusy => 'Someone was using the device';

  @override
  String get taskErrLeaseTimeout => 'Timed out waiting for the device';

  @override
  String get taskErrForbidden => 'Not allowed';

  @override
  String get taskErrUnsupported => 'The device does not support this';

  @override
  String get taskErrTimeout => 'Timed out';

  @override
  String get taskErrStepFailed => 'A step failed';

  @override
  String get runStepScript => 'Choose a script';

  @override
  String get runStepDevices => 'Choose devices';

  @override
  String get runSearchScripts => 'Search scripts';

  @override
  String get runNoScripts => 'No published scripts yet';

  @override
  String get runNoScriptsBody =>
      'Scripts published in the web console appear here';

  @override
  String get runNext => 'Next';

  @override
  String get runSelectAll => 'Select all';

  @override
  String get runClearAll => 'Clear';

  @override
  String get runNoDevices => 'No idle devices';

  @override
  String scriptVersion(int version) {
    return 'v$version';
  }

  @override
  String get agentGoalLabel => 'What should it do?';

  @override
  String get agentGoalHint =>
      'Open Settings and switch the language to English';

  @override
  String get agentPickDevice => 'On which device';

  @override
  String get agentModel => 'Model';

  @override
  String get agentStart => 'Start';

  @override
  String get agentNoModels =>
      'No Agent model is set up, or the platform is too old';

  @override
  String get agentStarted => 'Agent started';

  @override
  String get agentSteps => 'Steps';

  @override
  String get agentNoSteps => 'The Agent has not acted yet';

  @override
  String get agentCancel => 'Stop task';

  @override
  String get agentCancelTitle => 'Stop this Agent task?';

  @override
  String get agentCancelBody => 'The Agent stops after its current step';

  @override
  String get agentCancelConfirm => 'Stop';

  @override
  String agentTokens(int count) {
    return '$count tokens';
  }

  @override
  String get agentLoadFailed => 'Could not load the Agent task';

  @override
  String get durationUnderSecond => '<1s';

  @override
  String toolClearBody(String name) {
    return 'Clear data for $name? This cannot be undone';
  }

  @override
  String get screenshotShare => 'Share screenshot';

  @override
  String updateNewVersion(String version) {
    return 'New: $version';
  }

  @override
  String updateAvailableTitle(String version) {
    return 'Version $version is available';
  }

  @override
  String get updateLater => 'Later';

  @override
  String get agentThinking => 'Thinking';

  @override
  String get lockFailed => 'Not recognized, try again';

  @override
  String get lockLockedOut => 'Too many attempts. Try later or sign out';

  @override
  String get lockNotSetUp =>
      'This phone has no screen lock or fingerprint, so App lock cannot be used';

  @override
  String get lockUnavailable =>
      'Could not open the system prompt. You can sign out';

  @override
  String get meLanguageChinese => '中文';

  @override
  String get meLanguageEnglish => 'English';
}
