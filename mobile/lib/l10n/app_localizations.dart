import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:intl/intl.dart' as intl;

import 'app_localizations_en.dart';
import 'app_localizations_zh.dart';

// ignore_for_file: type=lint

/// Callers can lookup localized strings with an instance of AppLocalizations
/// returned by `AppLocalizations.of(context)`.
///
/// Applications need to include `AppLocalizations.delegate()` in their app's
/// `localizationDelegates` list, and the locales they support in the app's
/// `supportedLocales` list. For example:
///
/// ```dart
/// import 'l10n/app_localizations.dart';
///
/// return MaterialApp(
///   localizationsDelegates: AppLocalizations.localizationsDelegates,
///   supportedLocales: AppLocalizations.supportedLocales,
///   home: MyApplicationHome(),
/// );
/// ```
///
/// ## Update pubspec.yaml
///
/// Please make sure to update your pubspec.yaml to include the following
/// packages:
///
/// ```yaml
/// dependencies:
///   # Internationalization support.
///   flutter_localizations:
///     sdk: flutter
///   intl: any # Use the pinned version from flutter_localizations
///
///   # Rest of dependencies
/// ```
///
/// ## iOS Applications
///
/// iOS applications define key application metadata, including supported
/// locales, in an Info.plist file that is built into the application bundle.
/// To configure the locales supported by your app, you’ll need to edit this
/// file.
///
/// First, open your project’s ios/Runner.xcworkspace Xcode workspace file.
/// Then, in the Project Navigator, open the Info.plist file under the Runner
/// project’s Runner folder.
///
/// Next, select the Information Property List item, select Add Item from the
/// Editor menu, then select Localizations from the pop-up menu.
///
/// Select and expand the newly-created Localizations item then, for each
/// locale your application supports, add a new item and select the locale
/// you wish to add from the pop-up menu in the Value field. This list should
/// be consistent with the languages listed in the AppLocalizations.supportedLocales
/// property.
abstract class AppLocalizations {
  AppLocalizations(String locale)
    : localeName = intl.Intl.canonicalizedLocale(locale.toString());

  final String localeName;

  static AppLocalizations of(BuildContext context) {
    return Localizations.of<AppLocalizations>(context, AppLocalizations)!;
  }

  static const LocalizationsDelegate<AppLocalizations> delegate =
      _AppLocalizationsDelegate();

  /// A list of this localizations delegate along with the default localizations
  /// delegates.
  ///
  /// Returns a list of localizations delegates containing this delegate along with
  /// GlobalMaterialLocalizations.delegate, GlobalCupertinoLocalizations.delegate,
  /// and GlobalWidgetsLocalizations.delegate.
  ///
  /// Additional delegates can be added by appending to this list in
  /// MaterialApp. This list does not have to be used at all if a custom list
  /// of delegates is preferred or required.
  static const List<LocalizationsDelegate<dynamic>> localizationsDelegates =
      <LocalizationsDelegate<dynamic>>[
        delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
      ];

  /// A list of this localizations delegate's supported locales.
  static const List<Locale> supportedLocales = <Locale>[
    Locale('zh'),
    Locale('en'),
  ];

  /// No description provided for @appTitle.
  ///
  /// In en, this message translates to:
  /// **'Cloud phone'**
  String get appTitle;

  /// No description provided for @loginPlatformAddress.
  ///
  /// In en, this message translates to:
  /// **'Server address'**
  String get loginPlatformAddress;

  /// No description provided for @loginRestoreDefault.
  ///
  /// In en, this message translates to:
  /// **'Restore default'**
  String get loginRestoreDefault;

  /// No description provided for @loginUsername.
  ///
  /// In en, this message translates to:
  /// **'Account'**
  String get loginUsername;

  /// No description provided for @loginPassword.
  ///
  /// In en, this message translates to:
  /// **'Password'**
  String get loginPassword;

  /// No description provided for @loginSubmit.
  ///
  /// In en, this message translates to:
  /// **'Sign in'**
  String get loginSubmit;

  /// No description provided for @loginShowPassword.
  ///
  /// In en, this message translates to:
  /// **'Show password'**
  String get loginShowPassword;

  /// No description provided for @loginHidePassword.
  ///
  /// In en, this message translates to:
  /// **'Hide password'**
  String get loginHidePassword;

  /// No description provided for @loginAddressInvalid.
  ///
  /// In en, this message translates to:
  /// **'Server address must be https'**
  String get loginAddressInvalid;

  /// No description provided for @devicesTitle.
  ///
  /// In en, this message translates to:
  /// **'Devices'**
  String get devicesTitle;

  /// No description provided for @devicesSearch.
  ///
  /// In en, this message translates to:
  /// **'Search devices'**
  String get devicesSearch;

  /// No description provided for @logoutNotRevoked.
  ///
  /// In en, this message translates to:
  /// **'Signed out on this phone. The platform did not revoke this sign-in; remove it under Signed-in devices in the web console.'**
  String get logoutNotRevoked;

  /// No description provided for @devicesLogout.
  ///
  /// In en, this message translates to:
  /// **'Sign out'**
  String get devicesLogout;

  /// No description provided for @devicesEmptyTitle.
  ///
  /// In en, this message translates to:
  /// **'No cloud phones assigned to you'**
  String get devicesEmptyTitle;

  /// No description provided for @devicesEmptyBody.
  ///
  /// In en, this message translates to:
  /// **'Ask an administrator to assign a device'**
  String get devicesEmptyBody;

  /// No description provided for @devicesRetry.
  ///
  /// In en, this message translates to:
  /// **'Retry'**
  String get devicesRetry;

  /// No description provided for @devicesLoading.
  ///
  /// In en, this message translates to:
  /// **'Loading cloud phones'**
  String get devicesLoading;

  /// No description provided for @devicesRestoring.
  ///
  /// In en, this message translates to:
  /// **'Restoring session'**
  String get devicesRestoring;

  /// No description provided for @deviceIdle.
  ///
  /// In en, this message translates to:
  /// **'Idle'**
  String get deviceIdle;

  /// No description provided for @deviceAndroidIdle.
  ///
  /// In en, this message translates to:
  /// **'Android {release} · Idle'**
  String deviceAndroidIdle(String release);

  /// No description provided for @deviceOccupied.
  ///
  /// In en, this message translates to:
  /// **'In use by {user}'**
  String deviceOccupied(String user);

  /// No description provided for @deviceOccupiedUnknown.
  ///
  /// In en, this message translates to:
  /// **'In use by someone else'**
  String get deviceOccupiedUnknown;

  /// No description provided for @deviceStopped.
  ///
  /// In en, this message translates to:
  /// **'Stopped'**
  String get deviceStopped;

  /// No description provided for @deviceSelfElsewhere.
  ///
  /// In en, this message translates to:
  /// **'You are using this on another device'**
  String get deviceSelfElsewhere;

  /// No description provided for @deviceReleaseElsewhere.
  ///
  /// In en, this message translates to:
  /// **'You are using this device on another terminal. Release it and connect here?'**
  String get deviceReleaseElsewhere;

  /// No description provided for @deviceReleaseElsewhereAck.
  ///
  /// In en, this message translates to:
  /// **'Cancel'**
  String get deviceReleaseElsewhereAck;

  /// No description provided for @deviceReleaseAndConnect.
  ///
  /// In en, this message translates to:
  /// **'Release and connect'**
  String get deviceReleaseAndConnect;

  /// No description provided for @deviceSelfHere.
  ///
  /// In en, this message translates to:
  /// **'In use here'**
  String get deviceSelfHere;

  /// No description provided for @connectAcquire.
  ///
  /// In en, this message translates to:
  /// **'Taking control'**
  String get connectAcquire;

  /// No description provided for @connectNegotiate.
  ///
  /// In en, this message translates to:
  /// **'Connecting'**
  String get connectNegotiate;

  /// No description provided for @connectWait.
  ///
  /// In en, this message translates to:
  /// **'Waiting for picture'**
  String get connectWait;

  /// No description provided for @connectRetry.
  ///
  /// In en, this message translates to:
  /// **'Retry'**
  String get connectRetry;

  /// No description provided for @connectBack.
  ///
  /// In en, this message translates to:
  /// **'Back to list'**
  String get connectBack;

  /// No description provided for @connectReconnecting.
  ///
  /// In en, this message translates to:
  /// **'Unstable network, reconnecting ({attempt}/3)'**
  String connectReconnecting(int attempt);

  /// No description provided for @connectHeld.
  ///
  /// In en, this message translates to:
  /// **'Disconnected, control kept'**
  String get connectHeld;

  /// No description provided for @connectContinue.
  ///
  /// In en, this message translates to:
  /// **'Continue'**
  String get connectContinue;

  /// No description provided for @streamFirstFrame.
  ///
  /// In en, this message translates to:
  /// **'First frame {milliseconds} ms'**
  String streamFirstFrame(int milliseconds);

  /// No description provided for @navKeyboard.
  ///
  /// In en, this message translates to:
  /// **'Keyboard'**
  String get navKeyboard;

  /// No description provided for @navBack.
  ///
  /// In en, this message translates to:
  /// **'Back'**
  String get navBack;

  /// No description provided for @navHome.
  ///
  /// In en, this message translates to:
  /// **'Home'**
  String get navHome;

  /// No description provided for @navRecents.
  ///
  /// In en, this message translates to:
  /// **'Recents'**
  String get navRecents;

  /// No description provided for @navMore.
  ///
  /// In en, this message translates to:
  /// **'Tools'**
  String get navMore;

  /// No description provided for @qualitySmooth.
  ///
  /// In en, this message translates to:
  /// **'Smooth'**
  String get qualitySmooth;

  /// No description provided for @qualityStandard.
  ///
  /// In en, this message translates to:
  /// **'Standard'**
  String get qualityStandard;

  /// No description provided for @qualityHigh.
  ///
  /// In en, this message translates to:
  /// **'High'**
  String get qualityHigh;

  /// No description provided for @qualityAuto.
  ///
  /// In en, this message translates to:
  /// **'Auto · {profile}'**
  String qualityAuto(String profile);

  /// No description provided for @qualityAutomatic.
  ///
  /// In en, this message translates to:
  /// **'Auto'**
  String get qualityAutomatic;

  /// No description provided for @switchDevice.
  ///
  /// In en, this message translates to:
  /// **'Switch device'**
  String get switchDevice;

  /// No description provided for @switchConfirm.
  ///
  /// In en, this message translates to:
  /// **'Release {current} and connect to {target}?'**
  String switchConfirm(String current, String target);

  /// No description provided for @switchEmpty.
  ///
  /// In en, this message translates to:
  /// **'No device is available to switch to'**
  String get switchEmpty;

  /// No description provided for @toolScreenshot.
  ///
  /// In en, this message translates to:
  /// **'Screenshot'**
  String get toolScreenshot;

  /// No description provided for @toolClipboard.
  ///
  /// In en, this message translates to:
  /// **'Clipboard'**
  String get toolClipboard;

  /// No description provided for @toolLink.
  ///
  /// In en, this message translates to:
  /// **'Open link'**
  String get toolLink;

  /// No description provided for @toolLinkHint.
  ///
  /// In en, this message translates to:
  /// **'https://'**
  String get toolLinkHint;

  /// No description provided for @toolReboot.
  ///
  /// In en, this message translates to:
  /// **'Reboot'**
  String get toolReboot;

  /// No description provided for @toolRebootBody.
  ///
  /// In en, this message translates to:
  /// **'Reboot this cloud phone?'**
  String get toolRebootBody;

  /// No description provided for @toolRebootConfirm.
  ///
  /// In en, this message translates to:
  /// **'Reboot'**
  String get toolRebootConfirm;

  /// No description provided for @toolChannelClosed.
  ///
  /// In en, this message translates to:
  /// **'Tool channel closed. Tap to retry'**
  String get toolChannelClosed;

  /// No description provided for @toolPasteLocal.
  ///
  /// In en, this message translates to:
  /// **'Paste this phone\'s clipboard to the cloud phone'**
  String get toolPasteLocal;

  /// No description provided for @toolClipboardEmpty.
  ///
  /// In en, this message translates to:
  /// **'No cloud clipboard items yet'**
  String get toolClipboardEmpty;

  /// No description provided for @toolCopy.
  ///
  /// In en, this message translates to:
  /// **'Copy'**
  String get toolCopy;

  /// No description provided for @toolUploadPercent.
  ///
  /// In en, this message translates to:
  /// **'Uploading {percent}%'**
  String toolUploadPercent(int percent);

  /// No description provided for @toolSavedTo.
  ///
  /// In en, this message translates to:
  /// **'Saved to {path}'**
  String toolSavedTo(String path);

  /// No description provided for @toolInstall.
  ///
  /// In en, this message translates to:
  /// **'Install'**
  String get toolInstall;

  /// No description provided for @toolUpload.
  ///
  /// In en, this message translates to:
  /// **'Upload'**
  String get toolUpload;

  /// No description provided for @toolApps.
  ///
  /// In en, this message translates to:
  /// **'Apps'**
  String get toolApps;

  /// No description provided for @toolLaunch.
  ///
  /// In en, this message translates to:
  /// **'Launch'**
  String get toolLaunch;

  /// No description provided for @toolStop.
  ///
  /// In en, this message translates to:
  /// **'Stop'**
  String get toolStop;

  /// No description provided for @toolUninstall.
  ///
  /// In en, this message translates to:
  /// **'Uninstall'**
  String get toolUninstall;

  /// No description provided for @toolUninstallBody.
  ///
  /// In en, this message translates to:
  /// **'Uninstall {name}?'**
  String toolUninstallBody(String name);

  /// No description provided for @toolClearData.
  ///
  /// In en, this message translates to:
  /// **'Clear data'**
  String get toolClearData;

  /// No description provided for @toolClearTitle.
  ///
  /// In en, this message translates to:
  /// **'Clear data for {name}?'**
  String toolClearTitle(String name);

  /// No description provided for @toolClearConsequence.
  ///
  /// In en, this message translates to:
  /// **'The app goes back to a fresh install: accounts, settings and cache are deleted. This cannot be undone'**
  String get toolClearConsequence;

  /// No description provided for @toolUninstallConsequence.
  ///
  /// In en, this message translates to:
  /// **'The app and its data are removed from the cloud phone'**
  String get toolUninstallConsequence;

  /// No description provided for @toolLaunched.
  ///
  /// In en, this message translates to:
  /// **'Opened {name}'**
  String toolLaunched(String name);

  /// No description provided for @toolStopped.
  ///
  /// In en, this message translates to:
  /// **'Stopped {name}'**
  String toolStopped(String name);

  /// No description provided for @toolCleared.
  ///
  /// In en, this message translates to:
  /// **'Cleared data for {name}'**
  String toolCleared(String name);

  /// No description provided for @toolUninstalled.
  ///
  /// In en, this message translates to:
  /// **'Uninstalled {name}'**
  String toolUninstalled(String name);

  /// No description provided for @toolAppCount.
  ///
  /// In en, this message translates to:
  /// **'{count, plural, =1{1 app} other{{count} apps}}'**
  String toolAppCount(int count);

  /// No description provided for @toolAppSearch.
  ///
  /// In en, this message translates to:
  /// **'Search apps'**
  String get toolAppSearch;

  /// No description provided for @toolAppsEmpty.
  ///
  /// In en, this message translates to:
  /// **'No apps installed on this cloud phone yet'**
  String get toolAppsEmpty;

  /// No description provided for @moreSound.
  ///
  /// In en, this message translates to:
  /// **'Sound'**
  String get moreSound;

  /// No description provided for @moreVolumeUp.
  ///
  /// In en, this message translates to:
  /// **'Volume up'**
  String get moreVolumeUp;

  /// No description provided for @moreVolumeDown.
  ///
  /// In en, this message translates to:
  /// **'Volume down'**
  String get moreVolumeDown;

  /// No description provided for @morePower.
  ///
  /// In en, this message translates to:
  /// **'Power'**
  String get morePower;

  /// No description provided for @morePaste.
  ///
  /// In en, this message translates to:
  /// **'Paste to cloud phone'**
  String get morePaste;

  /// No description provided for @moreDebug.
  ///
  /// In en, this message translates to:
  /// **'Debug panel'**
  String get moreDebug;

  /// No description provided for @moreDisconnect.
  ///
  /// In en, this message translates to:
  /// **'Disconnect'**
  String get moreDisconnect;

  /// No description provided for @moreRelease.
  ///
  /// In en, this message translates to:
  /// **'Release device'**
  String get moreRelease;

  /// No description provided for @moreReleaseBody.
  ///
  /// In en, this message translates to:
  /// **'After release, others can use this cloud phone'**
  String get moreReleaseBody;

  /// No description provided for @moreReleaseConfirm.
  ///
  /// In en, this message translates to:
  /// **'Release'**
  String get moreReleaseConfirm;

  /// No description provided for @moreCancel.
  ///
  /// In en, this message translates to:
  /// **'Cancel'**
  String get moreCancel;

  /// No description provided for @controlRevoked.
  ///
  /// In en, this message translates to:
  /// **'Control was revoked: {reason}'**
  String controlRevoked(String reason);

  /// No description provided for @debugFirstFrameFromTap.
  ///
  /// In en, this message translates to:
  /// **'First frame (from tap) {milliseconds} ms'**
  String debugFirstFrameFromTap(int milliseconds);

  /// No description provided for @debugRtt.
  ///
  /// In en, this message translates to:
  /// **'RTT {p50}/{p95}'**
  String debugRtt(int p50, int p95);

  /// No description provided for @debugVideo.
  ///
  /// In en, this message translates to:
  /// **'Video {width}×{height} {fps}fps {kbps}kbps (target {target}kbps)'**
  String debugVideo(int width, int height, int fps, int kbps, int target);

  /// No description provided for @debugLoss.
  ///
  /// In en, this message translates to:
  /// **'Loss {count}'**
  String debugLoss(int count);

  /// No description provided for @debugJitter.
  ///
  /// In en, this message translates to:
  /// **'jitter {milliseconds}ms'**
  String debugJitter(int milliseconds);

  /// No description provided for @debugDecoder.
  ///
  /// In en, this message translates to:
  /// **'Decoder {name}'**
  String debugDecoder(String name);

  /// No description provided for @debugEpoch.
  ///
  /// In en, this message translates to:
  /// **'epoch {epoch}'**
  String debugEpoch(int epoch);

  /// No description provided for @debugCopy.
  ///
  /// In en, this message translates to:
  /// **'Copy'**
  String get debugCopy;

  /// No description provided for @statusDelay.
  ///
  /// In en, this message translates to:
  /// **'{milliseconds}ms'**
  String statusDelay(int milliseconds);

  /// No description provided for @qualitySwitching.
  ///
  /// In en, this message translates to:
  /// **'Switching quality'**
  String get qualitySwitching;

  /// No description provided for @apiInvalidCredentials.
  ///
  /// In en, this message translates to:
  /// **'Wrong account or password'**
  String get apiInvalidCredentials;

  /// No description provided for @apiPasswordChangeRequired.
  ///
  /// In en, this message translates to:
  /// **'Change your password in the web console first'**
  String get apiPasswordChangeRequired;

  /// No description provided for @apiNotPermitted.
  ///
  /// In en, this message translates to:
  /// **'This account cannot control devices remotely'**
  String get apiNotPermitted;

  /// No description provided for @apiDeviceOccupied.
  ///
  /// In en, this message translates to:
  /// **'In use by {user}'**
  String apiDeviceOccupied(String user);

  /// No description provided for @apiDeviceOccupiedUnknown.
  ///
  /// In en, this message translates to:
  /// **'In use by someone else'**
  String get apiDeviceOccupiedUnknown;

  /// No description provided for @apiJobActive.
  ///
  /// In en, this message translates to:
  /// **'An automation job is running. Try again later.'**
  String get apiJobActive;

  /// No description provided for @apiCapabilityUnsupported.
  ///
  /// In en, this message translates to:
  /// **'This device cannot be controlled from a phone'**
  String get apiCapabilityUnsupported;

  /// No description provided for @apiCapacityExhausted.
  ///
  /// In en, this message translates to:
  /// **'Too many connections. Try again later.'**
  String get apiCapacityExhausted;

  /// No description provided for @apiStreamTimeout.
  ///
  /// In en, this message translates to:
  /// **'The picture timed out. Try again.'**
  String get apiStreamTimeout;

  /// No description provided for @apiDeviceUnavailable.
  ///
  /// In en, this message translates to:
  /// **'The device is stopped or offline'**
  String get apiDeviceUnavailable;

  /// No description provided for @apiReleased.
  ///
  /// In en, this message translates to:
  /// **'Control released'**
  String get apiReleased;

  /// No description provided for @apiHoldExpired.
  ///
  /// In en, this message translates to:
  /// **'Disconnected for over 90 seconds. Control was released.'**
  String get apiHoldExpired;

  /// No description provided for @apiReconnectExhausted.
  ///
  /// In en, this message translates to:
  /// **'The network is unstable and reconnect failed. Connect again.'**
  String get apiReconnectExhausted;

  /// No description provided for @apiScrcpyExited.
  ///
  /// In en, this message translates to:
  /// **'The picture service stopped. Connect again.'**
  String get apiScrcpyExited;

  /// No description provided for @apiBackpressure.
  ///
  /// In en, this message translates to:
  /// **'The network is congested and the connection closed. Connect again.'**
  String get apiBackpressure;

  /// No description provided for @apiGatewayShutdown.
  ///
  /// In en, this message translates to:
  /// **'The service is updating. Connect again later.'**
  String get apiGatewayShutdown;

  /// No description provided for @apiRevoked.
  ///
  /// In en, this message translates to:
  /// **'An administrator revoked control'**
  String get apiRevoked;

  /// No description provided for @apiUnknown.
  ///
  /// In en, this message translates to:
  /// **'Something went wrong ({code}). Try again.'**
  String apiUnknown(String code);

  /// No description provided for @apiTlsUntrusted.
  ///
  /// In en, this message translates to:
  /// **'The server certificate is not trusted. Reinstall the internal build.'**
  String get apiTlsUntrusted;

  /// No description provided for @apiUnreachable.
  ///
  /// In en, this message translates to:
  /// **'Cannot reach the server. Check that the phone and the server are on the same network.'**
  String get apiUnreachable;

  /// No description provided for @tabDevices.
  ///
  /// In en, this message translates to:
  /// **'Devices'**
  String get tabDevices;

  /// No description provided for @tabTasks.
  ///
  /// In en, this message translates to:
  /// **'Tasks'**
  String get tabTasks;

  /// No description provided for @tabInbox.
  ///
  /// In en, this message translates to:
  /// **'Inbox'**
  String get tabInbox;

  /// No description provided for @tabMe.
  ///
  /// In en, this message translates to:
  /// **'Me'**
  String get tabMe;

  /// No description provided for @tasksEmptyBody.
  ///
  /// In en, this message translates to:
  /// **'Scripts and agent tasks show up here'**
  String get tasksEmptyBody;

  /// No description provided for @taskActive.
  ///
  /// In en, this message translates to:
  /// **'Active'**
  String get taskActive;

  /// No description provided for @taskEnded.
  ///
  /// In en, this message translates to:
  /// **'Finished'**
  String get taskEnded;

  /// No description provided for @taskQueued.
  ///
  /// In en, this message translates to:
  /// **'Queued'**
  String get taskQueued;

  /// No description provided for @taskRunning.
  ///
  /// In en, this message translates to:
  /// **'Running'**
  String get taskRunning;

  /// No description provided for @taskPartial.
  ///
  /// In en, this message translates to:
  /// **'Partial'**
  String get taskPartial;

  /// No description provided for @taskSucceeded.
  ///
  /// In en, this message translates to:
  /// **'Succeeded'**
  String get taskSucceeded;

  /// No description provided for @taskFailed.
  ///
  /// In en, this message translates to:
  /// **'Failed'**
  String get taskFailed;

  /// No description provided for @taskCancelled.
  ///
  /// In en, this message translates to:
  /// **'Cancelled'**
  String get taskCancelled;

  /// No description provided for @taskRunCount.
  ///
  /// In en, this message translates to:
  /// **'Run ({count})'**
  String taskRunCount(int count);

  /// No description provided for @taskTakeover.
  ///
  /// In en, this message translates to:
  /// **'Take over'**
  String get taskTakeover;

  /// No description provided for @taskNeedsTakeover.
  ///
  /// In en, this message translates to:
  /// **'Needs takeover'**
  String get taskNeedsTakeover;

  /// No description provided for @inboxEmptyBody.
  ///
  /// In en, this message translates to:
  /// **'Job results and announcements show up here'**
  String get inboxEmptyBody;

  /// No description provided for @inboxEmpty.
  ///
  /// In en, this message translates to:
  /// **'No messages'**
  String get inboxEmpty;

  /// No description provided for @inboxJobFinished.
  ///
  /// In en, this message translates to:
  /// **'Job finished'**
  String get inboxJobFinished;

  /// No description provided for @inboxAgentTakeover.
  ///
  /// In en, this message translates to:
  /// **'Needs takeover'**
  String get inboxAgentTakeover;

  /// No description provided for @inboxAgentFinished.
  ///
  /// In en, this message translates to:
  /// **'Agent task finished'**
  String get inboxAgentFinished;

  /// No description provided for @inboxLicenseExpiring.
  ///
  /// In en, this message translates to:
  /// **'License expiring'**
  String get inboxLicenseExpiring;

  /// No description provided for @inboxLicenseGrace.
  ///
  /// In en, this message translates to:
  /// **'License in grace'**
  String get inboxLicenseGrace;

  /// No description provided for @inboxLicenseExpired.
  ///
  /// In en, this message translates to:
  /// **'License expired'**
  String get inboxLicenseExpired;

  /// No description provided for @meEmptyBody.
  ///
  /// In en, this message translates to:
  /// **'Account, security, and about show up here'**
  String get meEmptyBody;

  /// No description provided for @reloginForFeatures.
  ///
  /// In en, this message translates to:
  /// **'Sign in again to enable new features'**
  String get reloginForFeatures;

  /// No description provided for @placeholderTitle.
  ///
  /// In en, this message translates to:
  /// **'Coming soon'**
  String get placeholderTitle;

  /// No description provided for @trustFingerprintMismatch.
  ///
  /// In en, this message translates to:
  /// **'The certificate fingerprint does not match. Connection stopped. Confirm the QR code comes from your platform.'**
  String get trustFingerprintMismatch;

  /// No description provided for @welcomeBody.
  ///
  /// In en, this message translates to:
  /// **'Use your company\'s cloud phones'**
  String get welcomeBody;

  /// No description provided for @scanPair.
  ///
  /// In en, this message translates to:
  /// **'Scan to connect'**
  String get scanPair;

  /// No description provided for @addServerManually.
  ///
  /// In en, this message translates to:
  /// **'Add a server manually'**
  String get addServerManually;

  /// No description provided for @consentLead.
  ///
  /// In en, this message translates to:
  /// **'I have read and agree to the'**
  String get consentLead;

  /// No description provided for @consentAnd.
  ///
  /// In en, this message translates to:
  /// **'and'**
  String get consentAnd;

  /// No description provided for @termsTitle.
  ///
  /// In en, this message translates to:
  /// **'Terms'**
  String get termsTitle;

  /// No description provided for @privacyTitle.
  ///
  /// In en, this message translates to:
  /// **'Privacy Policy'**
  String get privacyTitle;

  /// No description provided for @scanHint.
  ///
  /// In en, this message translates to:
  /// **'Scan the QR code on the web console'**
  String get scanHint;

  /// No description provided for @cameraRequired.
  ///
  /// In en, this message translates to:
  /// **'Camera access is required to scan'**
  String get cameraRequired;

  /// No description provided for @openSettings.
  ///
  /// In en, this message translates to:
  /// **'Open Settings'**
  String get openSettings;

  /// No description provided for @notPairQr.
  ///
  /// In en, this message translates to:
  /// **'This is not a pairing QR code'**
  String get notPairQr;

  /// No description provided for @qrUnsupported.
  ///
  /// In en, this message translates to:
  /// **'This QR code version is not supported. Update the app.'**
  String get qrUnsupported;

  /// No description provided for @qrMalformed.
  ///
  /// In en, this message translates to:
  /// **'This QR code is incomplete. Scan it again.'**
  String get qrMalformed;

  /// No description provided for @connectVerify.
  ///
  /// In en, this message translates to:
  /// **'Check certificate'**
  String get connectVerify;

  /// No description provided for @connectLogin.
  ///
  /// In en, this message translates to:
  /// **'Sign in'**
  String get connectLogin;

  /// No description provided for @connectDone.
  ///
  /// In en, this message translates to:
  /// **'Done'**
  String get connectDone;

  /// No description provided for @rescan.
  ///
  /// In en, this message translates to:
  /// **'Scan again'**
  String get rescan;

  /// No description provided for @goBack.
  ///
  /// In en, this message translates to:
  /// **'Back'**
  String get goBack;

  /// No description provided for @nextStep.
  ///
  /// In en, this message translates to:
  /// **'Next'**
  String get nextStep;

  /// No description provided for @fingerprintTitle.
  ///
  /// In en, this message translates to:
  /// **'Check the certificate fingerprint'**
  String get fingerprintTitle;

  /// No description provided for @fingerprintBody.
  ///
  /// In en, this message translates to:
  /// **'Ask an administrator to confirm this fingerprint matches System, then Mobile, on the web console.'**
  String get fingerprintBody;

  /// No description provided for @fingerprintMatch.
  ///
  /// In en, this message translates to:
  /// **'Matches, continue'**
  String get fingerprintMatch;

  /// No description provided for @fingerprintReject.
  ///
  /// In en, this message translates to:
  /// **'Does not match'**
  String get fingerprintReject;

  /// No description provided for @setNewPassword.
  ///
  /// In en, this message translates to:
  /// **'Set a new password'**
  String get setNewPassword;

  /// No description provided for @newPassword.
  ///
  /// In en, this message translates to:
  /// **'New password'**
  String get newPassword;

  /// No description provided for @confirmPassword.
  ///
  /// In en, this message translates to:
  /// **'Confirm password'**
  String get confirmPassword;

  /// No description provided for @firstLoginPassword.
  ///
  /// In en, this message translates to:
  /// **'Set a new password to finish signing in'**
  String get firstLoginPassword;

  /// No description provided for @passwordTooShort.
  ///
  /// In en, this message translates to:
  /// **'Use at least 8 characters'**
  String get passwordTooShort;

  /// No description provided for @passwordMismatch.
  ///
  /// In en, this message translates to:
  /// **'The passwords do not match'**
  String get passwordMismatch;

  /// No description provided for @passwordUnchanged.
  ///
  /// In en, this message translates to:
  /// **'The new password must be different'**
  String get passwordUnchanged;

  /// No description provided for @biometricTitle.
  ///
  /// In en, this message translates to:
  /// **'Unlock {product} with Face ID?'**
  String biometricTitle(String product);

  /// No description provided for @biometricEnable.
  ///
  /// In en, this message translates to:
  /// **'Turn on'**
  String get biometricEnable;

  /// No description provided for @biometricLater.
  ///
  /// In en, this message translates to:
  /// **'Not now'**
  String get biometricLater;

  /// No description provided for @biometricRequired.
  ///
  /// In en, this message translates to:
  /// **'Your administrator requires this'**
  String get biometricRequired;

  /// No description provided for @apiPairingInvalid.
  ///
  /// In en, this message translates to:
  /// **'This QR code has expired. Generate a new one on the web console.'**
  String get apiPairingInvalid;

  /// No description provided for @apiTrustUnavailable.
  ///
  /// In en, this message translates to:
  /// **'The server has no certificate configured. Contact an administrator.'**
  String get apiTrustUnavailable;

  /// No description provided for @meAccount.
  ///
  /// In en, this message translates to:
  /// **'Account and security'**
  String get meAccount;

  /// No description provided for @meChangePassword.
  ///
  /// In en, this message translates to:
  /// **'Change password'**
  String get meChangePassword;

  /// No description provided for @meLoginDevices.
  ///
  /// In en, this message translates to:
  /// **'Signed-in devices'**
  String get meLoginDevices;

  /// No description provided for @meAppLock.
  ///
  /// In en, this message translates to:
  /// **'App lock'**
  String get meAppLock;

  /// No description provided for @meIdleLock.
  ///
  /// In en, this message translates to:
  /// **'Lock after idle'**
  String get meIdleLock;

  /// No description provided for @meIdleMinutes.
  ///
  /// In en, this message translates to:
  /// **'{minutes} min'**
  String meIdleMinutes(int minutes);

  /// No description provided for @mePrefs.
  ///
  /// In en, this message translates to:
  /// **'Preferences'**
  String get mePrefs;

  /// No description provided for @meQuality.
  ///
  /// In en, this message translates to:
  /// **'Default quality'**
  String get meQuality;

  /// No description provided for @meNavMode.
  ///
  /// In en, this message translates to:
  /// **'Navigation'**
  String get meNavMode;

  /// No description provided for @meNavBar.
  ///
  /// In en, this message translates to:
  /// **'Bar'**
  String get meNavBar;

  /// No description provided for @meNavSide.
  ///
  /// In en, this message translates to:
  /// **'Side'**
  String get meNavSide;

  /// No description provided for @meNavBall.
  ///
  /// In en, this message translates to:
  /// **'Bubble'**
  String get meNavBall;

  /// No description provided for @meNavImmersive.
  ///
  /// In en, this message translates to:
  /// **'Immersive'**
  String get meNavImmersive;

  /// No description provided for @meHaptics.
  ///
  /// In en, this message translates to:
  /// **'Haptics'**
  String get meHaptics;

  /// No description provided for @meLanguage.
  ///
  /// In en, this message translates to:
  /// **'Language'**
  String get meLanguage;

  /// No description provided for @meFollowSystem.
  ///
  /// In en, this message translates to:
  /// **'System'**
  String get meFollowSystem;

  /// No description provided for @languageNameZh.
  ///
  /// In en, this message translates to:
  /// **'Chinese'**
  String get languageNameZh;

  /// No description provided for @meAppearance.
  ///
  /// In en, this message translates to:
  /// **'Appearance'**
  String get meAppearance;

  /// No description provided for @meAppearanceLight.
  ///
  /// In en, this message translates to:
  /// **'Light'**
  String get meAppearanceLight;

  /// No description provided for @meAppearanceDark.
  ///
  /// In en, this message translates to:
  /// **'Dark'**
  String get meAppearanceDark;

  /// No description provided for @meSupport.
  ///
  /// In en, this message translates to:
  /// **'Support'**
  String get meSupport;

  /// No description provided for @meDiagnostics.
  ///
  /// In en, this message translates to:
  /// **'Upload diagnostics'**
  String get meDiagnostics;

  /// No description provided for @meDiagnosticsNote.
  ///
  /// In en, this message translates to:
  /// **'Note'**
  String get meDiagnosticsNote;

  /// No description provided for @meDiagnosticsSend.
  ///
  /// In en, this message translates to:
  /// **'Upload'**
  String get meDiagnosticsSend;

  /// No description provided for @meDiagnosticsShare.
  ///
  /// In en, this message translates to:
  /// **'Share'**
  String get meDiagnosticsShare;

  /// No description provided for @meDiagnosticsSent.
  ///
  /// In en, this message translates to:
  /// **'Diagnostics uploaded'**
  String get meDiagnosticsSent;

  /// No description provided for @meDiagnosticsTooBig.
  ///
  /// In en, this message translates to:
  /// **'The package is larger than 5 MB. Contact an administrator.'**
  String get meDiagnosticsTooBig;

  /// No description provided for @meContact.
  ///
  /// In en, this message translates to:
  /// **'Contact support'**
  String get meContact;

  /// No description provided for @meContactBody.
  ///
  /// In en, this message translates to:
  /// **'Contact your administrator'**
  String get meContactBody;

  /// No description provided for @meAbout.
  ///
  /// In en, this message translates to:
  /// **'About'**
  String get meAbout;

  /// No description provided for @meServers.
  ///
  /// In en, this message translates to:
  /// **'Servers'**
  String get meServers;

  /// No description provided for @meAddServer.
  ///
  /// In en, this message translates to:
  /// **'Add a server'**
  String get meAddServer;

  /// No description provided for @meAdmin.
  ///
  /// In en, this message translates to:
  /// **'Admin overview'**
  String get meAdmin;

  /// No description provided for @adminInstances.
  ///
  /// In en, this message translates to:
  /// **'Instances'**
  String get adminInstances;

  /// No description provided for @adminMobile.
  ///
  /// In en, this message translates to:
  /// **'Mobile devices'**
  String get adminMobile;

  /// No description provided for @adminForceRelease.
  ///
  /// In en, this message translates to:
  /// **'Force release'**
  String get adminForceRelease;

  /// No description provided for @adminForceBody.
  ///
  /// In en, this message translates to:
  /// **'Force-release this session? The other side disconnects now.'**
  String get adminForceBody;

  /// No description provided for @compatiblePlatform.
  ///
  /// In en, this message translates to:
  /// **'This platform is older, so some features are unavailable'**
  String get compatiblePlatform;

  /// No description provided for @meThisDevice.
  ///
  /// In en, this message translates to:
  /// **'This device'**
  String get meThisDevice;

  /// No description provided for @meRevoke.
  ///
  /// In en, this message translates to:
  /// **'Revoke'**
  String get meRevoke;

  /// No description provided for @meNoDevices.
  ///
  /// In en, this message translates to:
  /// **'No other signed-in devices'**
  String get meNoDevices;

  /// No description provided for @meDeleteServer.
  ///
  /// In en, this message translates to:
  /// **'The server you are using cannot be removed'**
  String get meDeleteServer;

  /// No description provided for @mePlatformVersion.
  ///
  /// In en, this message translates to:
  /// **'Platform'**
  String get mePlatformVersion;

  /// No description provided for @meLicense.
  ///
  /// In en, this message translates to:
  /// **'License'**
  String get meLicense;

  /// No description provided for @meCheckUpdate.
  ///
  /// In en, this message translates to:
  /// **'Check for updates'**
  String get meCheckUpdate;

  /// No description provided for @meUpToDate.
  ///
  /// In en, this message translates to:
  /// **'You are up to date'**
  String get meUpToDate;

  /// No description provided for @meOpenSource.
  ///
  /// In en, this message translates to:
  /// **'Open-source licenses'**
  String get meOpenSource;

  /// No description provided for @mePasswordChanged.
  ///
  /// In en, this message translates to:
  /// **'Password updated'**
  String get mePasswordChanged;

  /// No description provided for @meCrashTitle.
  ///
  /// In en, this message translates to:
  /// **'The app closed unexpectedly'**
  String get meCrashTitle;

  /// No description provided for @meCrashBody.
  ///
  /// In en, this message translates to:
  /// **'Upload a diagnostics package?'**
  String get meCrashBody;

  /// No description provided for @meCrashUpload.
  ///
  /// In en, this message translates to:
  /// **'Upload'**
  String get meCrashUpload;

  /// No description provided for @meCrashSkip.
  ///
  /// In en, this message translates to:
  /// **'Not now'**
  String get meCrashSkip;

  /// No description provided for @lockUnlock.
  ///
  /// In en, this message translates to:
  /// **'Unlock'**
  String get lockUnlock;

  /// No description provided for @lockReason.
  ///
  /// In en, this message translates to:
  /// **'Unlock to keep using the cloud phone'**
  String get lockReason;

  /// No description provided for @screenCaptured.
  ///
  /// In en, this message translates to:
  /// **'The picture is hidden while the screen is recorded'**
  String get screenCaptured;

  /// No description provided for @forceUpdateTitle.
  ///
  /// In en, this message translates to:
  /// **'Update to {version} to keep using the app'**
  String forceUpdateTitle(String version);

  /// No description provided for @forceUpdateAction.
  ///
  /// In en, this message translates to:
  /// **'Update'**
  String get forceUpdateAction;

  /// No description provided for @forceUpdateTestFlight.
  ///
  /// In en, this message translates to:
  /// **'Open TestFlight'**
  String get forceUpdateTestFlight;

  /// No description provided for @updateChecksumFailed.
  ///
  /// In en, this message translates to:
  /// **'The update file failed its check. Try again.'**
  String get updateChecksumFailed;

  /// No description provided for @filterAll.
  ///
  /// In en, this message translates to:
  /// **'All'**
  String get filterAll;

  /// No description provided for @filterIdle.
  ///
  /// In en, this message translates to:
  /// **'Idle'**
  String get filterIdle;

  /// No description provided for @filterMine.
  ///
  /// In en, this message translates to:
  /// **'Mine'**
  String get filterMine;

  /// No description provided for @filterElsewhere.
  ///
  /// In en, this message translates to:
  /// **'Other device'**
  String get filterElsewhere;

  /// No description provided for @filterBusy.
  ///
  /// In en, this message translates to:
  /// **'In use'**
  String get filterBusy;

  /// No description provided for @filterStopped.
  ///
  /// In en, this message translates to:
  /// **'Stopped'**
  String get filterStopped;

  /// No description provided for @filterOffline.
  ///
  /// In en, this message translates to:
  /// **'Offline'**
  String get filterOffline;

  /// No description provided for @filterEmpty.
  ///
  /// In en, this message translates to:
  /// **'Nothing matches'**
  String get filterEmpty;

  /// No description provided for @filterClear.
  ///
  /// In en, this message translates to:
  /// **'Clear filters'**
  String get filterClear;

  /// No description provided for @groupAll.
  ///
  /// In en, this message translates to:
  /// **'All groups'**
  String get groupAll;

  /// No description provided for @pinDevice.
  ///
  /// In en, this message translates to:
  /// **'Add to favorites'**
  String get pinDevice;

  /// No description provided for @unpinDevice.
  ///
  /// In en, this message translates to:
  /// **'Remove from favorites'**
  String get unpinDevice;

  /// No description provided for @renameDevice.
  ///
  /// In en, this message translates to:
  /// **'Set alias'**
  String get renameDevice;

  /// No description provided for @saveAlias.
  ///
  /// In en, this message translates to:
  /// **'Save'**
  String get saveAlias;

  /// No description provided for @detailConnect.
  ///
  /// In en, this message translates to:
  /// **'Connect'**
  String get detailConnect;

  /// No description provided for @detailResume.
  ///
  /// In en, this message translates to:
  /// **'Continue'**
  String get detailResume;

  /// No description provided for @detailInUse.
  ///
  /// In en, this message translates to:
  /// **'{user} is using it'**
  String detailInUse(String user);

  /// No description provided for @detailQuick.
  ///
  /// In en, this message translates to:
  /// **'Shortcuts'**
  String get detailQuick;

  /// No description provided for @detailInstall.
  ///
  /// In en, this message translates to:
  /// **'Install app'**
  String get detailInstall;

  /// No description provided for @detailUpload.
  ///
  /// In en, this message translates to:
  /// **'Upload file'**
  String get detailUpload;

  /// No description provided for @detailApps.
  ///
  /// In en, this message translates to:
  /// **'Apps'**
  String get detailApps;

  /// No description provided for @detailReboot.
  ///
  /// In en, this message translates to:
  /// **'Restart'**
  String get detailReboot;

  /// No description provided for @detailInfo.
  ///
  /// In en, this message translates to:
  /// **'Info'**
  String get detailInfo;

  /// No description provided for @detailAndroid.
  ///
  /// In en, this message translates to:
  /// **'Android'**
  String get detailAndroid;

  /// No description provided for @detailSpec.
  ///
  /// In en, this message translates to:
  /// **'Spec'**
  String get detailSpec;

  /// No description provided for @detailResolution.
  ///
  /// In en, this message translates to:
  /// **'Resolution'**
  String get detailResolution;

  /// No description provided for @detailGroups.
  ///
  /// In en, this message translates to:
  /// **'Groups'**
  String get detailGroups;

  /// No description provided for @detailInstance.
  ///
  /// In en, this message translates to:
  /// **'Instance ID'**
  String get detailInstance;

  /// No description provided for @detailUptime.
  ///
  /// In en, this message translates to:
  /// **'Uptime'**
  String get detailUptime;

  /// No description provided for @detailSession.
  ///
  /// In en, this message translates to:
  /// **'Session'**
  String get detailSession;

  /// No description provided for @detailRelease.
  ///
  /// In en, this message translates to:
  /// **'Release'**
  String get detailRelease;

  /// No description provided for @detailMissing.
  ///
  /// In en, this message translates to:
  /// **'—'**
  String get detailMissing;

  /// No description provided for @connectCaption.
  ///
  /// In en, this message translates to:
  /// **'LAN · Auto quality'**
  String get connectCaption;

  /// No description provided for @coachNav.
  ///
  /// In en, this message translates to:
  /// **'The bar is the cloud phone navigation'**
  String get coachNav;

  /// No description provided for @coachTools.
  ///
  /// In en, this message translates to:
  /// **'More tools are here'**
  String get coachTools;

  /// No description provided for @coachStatus.
  ///
  /// In en, this message translates to:
  /// **'Tap the top of the screen for the status'**
  String get coachStatus;

  /// No description provided for @coachSkip.
  ///
  /// In en, this message translates to:
  /// **'Skip'**
  String get coachSkip;

  /// No description provided for @coachNext.
  ///
  /// In en, this message translates to:
  /// **'Next'**
  String get coachNext;

  /// No description provided for @deviceCount.
  ///
  /// In en, this message translates to:
  /// **'{count} devices'**
  String deviceCount(int count);

  /// No description provided for @viewCards.
  ///
  /// In en, this message translates to:
  /// **'Card view'**
  String get viewCards;

  /// No description provided for @viewGrid.
  ///
  /// In en, this message translates to:
  /// **'Grid view'**
  String get viewGrid;

  /// No description provided for @sectionPinned.
  ///
  /// In en, this message translates to:
  /// **'Favorites'**
  String get sectionPinned;

  /// No description provided for @sectionAllDevices.
  ///
  /// In en, this message translates to:
  /// **'All devices'**
  String get sectionAllDevices;

  /// No description provided for @deviceDetails.
  ///
  /// In en, this message translates to:
  /// **'View details'**
  String get deviceDetails;

  /// No description provided for @deviceLastUsed.
  ///
  /// In en, this message translates to:
  /// **'Last used {when}'**
  String deviceLastUsed(String when);

  /// No description provided for @timeJustNow.
  ///
  /// In en, this message translates to:
  /// **'just now'**
  String get timeJustNow;

  /// No description provided for @timeMinutesAgo.
  ///
  /// In en, this message translates to:
  /// **'{minutes} min ago'**
  String timeMinutesAgo(int minutes);

  /// No description provided for @timeYesterday.
  ///
  /// In en, this message translates to:
  /// **'yesterday {time}'**
  String timeYesterday(String time);

  /// No description provided for @timeMonthDay.
  ///
  /// In en, this message translates to:
  /// **'{month}/{day}'**
  String timeMonthDay(int month, int day);

  /// No description provided for @filterGroup.
  ///
  /// In en, this message translates to:
  /// **'Group'**
  String get filterGroup;

  /// No description provided for @reloginAction.
  ///
  /// In en, this message translates to:
  /// **'Sign in again'**
  String get reloginAction;

  /// No description provided for @reloginBody.
  ///
  /// In en, this message translates to:
  /// **'Your sign-in predates this version, so tools, tasks and admin are off'**
  String get reloginBody;

  /// No description provided for @deviceReleaseMine.
  ///
  /// In en, this message translates to:
  /// **'Release'**
  String get deviceReleaseMine;

  /// No description provided for @loginTitle.
  ///
  /// In en, this message translates to:
  /// **'Sign in'**
  String get loginTitle;

  /// No description provided for @loginSubtitle.
  ///
  /// In en, this message translates to:
  /// **'Use your company platform account'**
  String get loginSubtitle;

  /// No description provided for @loginForgot.
  ///
  /// In en, this message translates to:
  /// **'Forgot your password? Ask an administrator to reset it'**
  String get loginForgot;

  /// No description provided for @loginOtherServer.
  ///
  /// In en, this message translates to:
  /// **'Use another server'**
  String get loginOtherServer;

  /// No description provided for @meTitle.
  ///
  /// In en, this message translates to:
  /// **'Me'**
  String get meTitle;

  /// No description provided for @meSwitchServer.
  ///
  /// In en, this message translates to:
  /// **'Switch'**
  String get meSwitchServer;

  /// No description provided for @meAdminSummary.
  ///
  /// In en, this message translates to:
  /// **'License, capacity and active sessions'**
  String get meAdminSummary;

  /// No description provided for @toolCopied.
  ///
  /// In en, this message translates to:
  /// **'Copied'**
  String get toolCopied;

  /// No description provided for @apiBadResponse.
  ///
  /// In en, this message translates to:
  /// **'The server replied with data this App cannot read. Check the platform version.'**
  String get apiBadResponse;

  /// No description provided for @biometricTitleAndroid.
  ///
  /// In en, this message translates to:
  /// **'Unlock {product} with your fingerprint?'**
  String biometricTitleAndroid(String product);

  /// No description provided for @coachDone.
  ///
  /// In en, this message translates to:
  /// **'Got it'**
  String get coachDone;

  /// No description provided for @coachStep.
  ///
  /// In en, this message translates to:
  /// **'{step}/{total}'**
  String coachStep(int step, int total);

  /// No description provided for @moreDisconnectHint.
  ///
  /// In en, this message translates to:
  /// **'Keeps control for 90 s'**
  String get moreDisconnectHint;

  /// No description provided for @toolQuality.
  ///
  /// In en, this message translates to:
  /// **'Quality'**
  String get toolQuality;

  /// No description provided for @connectBackToList.
  ///
  /// In en, this message translates to:
  /// **'Back to devices'**
  String get connectBackToList;

  /// No description provided for @toolInstalling.
  ///
  /// In en, this message translates to:
  /// **'Installing…'**
  String get toolInstalling;

  /// No description provided for @toolInstalled.
  ///
  /// In en, this message translates to:
  /// **'Installed'**
  String get toolInstalled;

  /// No description provided for @toolFailed.
  ///
  /// In en, this message translates to:
  /// **'Failed: {reason}'**
  String toolFailed(String reason);

  /// No description provided for @toolRebooting.
  ///
  /// In en, this message translates to:
  /// **'The cloud phone is restarting. Connect again in about a minute.'**
  String get toolRebooting;

  /// No description provided for @jobStarted.
  ///
  /// In en, this message translates to:
  /// **'Started on {count} device(s)'**
  String jobStarted(int count);

  /// No description provided for @inboxToday.
  ///
  /// In en, this message translates to:
  /// **'Today'**
  String get inboxToday;

  /// No description provided for @inboxYesterday.
  ///
  /// In en, this message translates to:
  /// **'Yesterday'**
  String get inboxYesterday;

  /// No description provided for @inboxEarlier.
  ///
  /// In en, this message translates to:
  /// **'Earlier'**
  String get inboxEarlier;

  /// No description provided for @adminLicense.
  ///
  /// In en, this message translates to:
  /// **'License'**
  String get adminLicense;

  /// No description provided for @adminCapacity.
  ///
  /// In en, this message translates to:
  /// **'Host capacity'**
  String get adminCapacity;

  /// No description provided for @adminSessions.
  ///
  /// In en, this message translates to:
  /// **'Active sessions'**
  String get adminSessions;

  /// No description provided for @adminNoSessions.
  ///
  /// In en, this message translates to:
  /// **'No one is using a device'**
  String get adminNoSessions;

  /// No description provided for @adminCpu.
  ///
  /// In en, this message translates to:
  /// **'CPU'**
  String get adminCpu;

  /// No description provided for @adminMemory.
  ///
  /// In en, this message translates to:
  /// **'Memory'**
  String get adminMemory;

  /// No description provided for @adminDisk.
  ///
  /// In en, this message translates to:
  /// **'Disk'**
  String get adminDisk;

  /// No description provided for @adminCores.
  ///
  /// In en, this message translates to:
  /// **'{used} / {total} cores'**
  String adminCores(String used, String total);

  /// No description provided for @adminGb.
  ///
  /// In en, this message translates to:
  /// **'{used} / {total} GB'**
  String adminGb(String used, String total);

  /// No description provided for @adminCount.
  ///
  /// In en, this message translates to:
  /// **'{used} / {total}'**
  String adminCount(int used, int total);

  /// No description provided for @adminExpires.
  ///
  /// In en, this message translates to:
  /// **'Expires {date}'**
  String adminExpires(String date);

  /// No description provided for @adminNoExpiry.
  ///
  /// In en, this message translates to:
  /// **'No expiry'**
  String get adminNoExpiry;

  /// No description provided for @adminEditionStandard.
  ///
  /// In en, this message translates to:
  /// **'Standard'**
  String get adminEditionStandard;

  /// No description provided for @adminEditionProfessional.
  ///
  /// In en, this message translates to:
  /// **'Professional'**
  String get adminEditionProfessional;

  /// No description provided for @adminEditionEnterprise.
  ///
  /// In en, this message translates to:
  /// **'Enterprise'**
  String get adminEditionEnterprise;

  /// No description provided for @adminUnlicensed.
  ///
  /// In en, this message translates to:
  /// **'Not licensed'**
  String get adminUnlicensed;

  /// No description provided for @adminStateValid.
  ///
  /// In en, this message translates to:
  /// **'Valid'**
  String get adminStateValid;

  /// No description provided for @adminStateExpiring.
  ///
  /// In en, this message translates to:
  /// **'Expiring'**
  String get adminStateExpiring;

  /// No description provided for @adminStateGrace.
  ///
  /// In en, this message translates to:
  /// **'Grace period'**
  String get adminStateGrace;

  /// No description provided for @adminStateExpired.
  ///
  /// In en, this message translates to:
  /// **'Expired'**
  String get adminStateExpired;

  /// No description provided for @adminStateInvalid.
  ///
  /// In en, this message translates to:
  /// **'Invalid'**
  String get adminStateInvalid;

  /// No description provided for @adminSessionYou.
  ///
  /// In en, this message translates to:
  /// **'You · {duration}'**
  String adminSessionYou(String duration);

  /// No description provided for @adminSessionOther.
  ///
  /// In en, this message translates to:
  /// **'Another user · {duration}'**
  String adminSessionOther(String duration);

  /// No description provided for @adminMinutes.
  ///
  /// In en, this message translates to:
  /// **'{minutes} min'**
  String adminMinutes(int minutes);

  /// No description provided for @adminHours.
  ///
  /// In en, this message translates to:
  /// **'{hours} h {minutes} min'**
  String adminHours(int hours, int minutes);

  /// No description provided for @adminReleased.
  ///
  /// In en, this message translates to:
  /// **'Released'**
  String get adminReleased;

  /// No description provided for @taskNew.
  ///
  /// In en, this message translates to:
  /// **'New'**
  String get taskNew;

  /// No description provided for @taskNewScript.
  ///
  /// In en, this message translates to:
  /// **'Run script'**
  String get taskNewScript;

  /// No description provided for @taskNewAgent.
  ///
  /// In en, this message translates to:
  /// **'Agent task'**
  String get taskNewAgent;

  /// No description provided for @taskEmptyActive.
  ///
  /// In en, this message translates to:
  /// **'Nothing is running'**
  String get taskEmptyActive;

  /// No description provided for @taskEmptyEnded.
  ///
  /// In en, this message translates to:
  /// **'No finished tasks yet'**
  String get taskEmptyEnded;

  /// No description provided for @taskDevices.
  ///
  /// In en, this message translates to:
  /// **'{count, plural, =1{1 device} other{{count} devices}}'**
  String taskDevices(int count);

  /// No description provided for @taskOkCount.
  ///
  /// In en, this message translates to:
  /// **'{count} succeeded'**
  String taskOkCount(int count);

  /// No description provided for @taskFailedCount.
  ///
  /// In en, this message translates to:
  /// **'{count} failed'**
  String taskFailedCount(int count);

  /// No description provided for @taskCancelledCount.
  ///
  /// In en, this message translates to:
  /// **'{count} cancelled'**
  String taskCancelledCount(int count);

  /// No description provided for @taskPendingCount.
  ///
  /// In en, this message translates to:
  /// **'{count} waiting'**
  String taskPendingCount(int count);

  /// No description provided for @taskRunningCount.
  ///
  /// In en, this message translates to:
  /// **'{count} running'**
  String taskRunningCount(int count);

  /// No description provided for @taskScriptJob.
  ///
  /// In en, this message translates to:
  /// **'Script job'**
  String get taskScriptJob;

  /// No description provided for @taskBudgetExhausted.
  ///
  /// In en, this message translates to:
  /// **'Budget used up'**
  String get taskBudgetExhausted;

  /// No description provided for @jobActionInstall.
  ///
  /// In en, this message translates to:
  /// **'Install app'**
  String get jobActionInstall;

  /// No description provided for @jobActionUninstall.
  ///
  /// In en, this message translates to:
  /// **'Uninstall app'**
  String get jobActionUninstall;

  /// No description provided for @jobActionLaunch.
  ///
  /// In en, this message translates to:
  /// **'Open app'**
  String get jobActionLaunch;

  /// No description provided for @jobActionStop.
  ///
  /// In en, this message translates to:
  /// **'Stop app'**
  String get jobActionStop;

  /// No description provided for @jobActionFilePush.
  ///
  /// In en, this message translates to:
  /// **'Push file'**
  String get jobActionFilePush;

  /// No description provided for @jobActionSettings.
  ///
  /// In en, this message translates to:
  /// **'Change setting'**
  String get jobActionSettings;

  /// No description provided for @jobActionScreenshot.
  ///
  /// In en, this message translates to:
  /// **'Screenshot'**
  String get jobActionScreenshot;

  /// No description provided for @jobActionReboot.
  ///
  /// In en, this message translates to:
  /// **'Reboot'**
  String get jobActionReboot;

  /// No description provided for @jobDevices.
  ///
  /// In en, this message translates to:
  /// **'Devices'**
  String get jobDevices;

  /// No description provided for @jobCancel.
  ///
  /// In en, this message translates to:
  /// **'Cancel job'**
  String get jobCancel;

  /// No description provided for @jobCancelTitle.
  ///
  /// In en, this message translates to:
  /// **'Cancel this job?'**
  String get jobCancelTitle;

  /// No description provided for @jobCancelBody.
  ///
  /// In en, this message translates to:
  /// **'Devices that have not started will not run; running ones stop after the current step'**
  String get jobCancelBody;

  /// No description provided for @jobCancelDone.
  ///
  /// In en, this message translates to:
  /// **'Job cancelled'**
  String get jobCancelDone;

  /// No description provided for @jobStartedAt.
  ///
  /// In en, this message translates to:
  /// **'Started {time}'**
  String jobStartedAt(String time);

  /// No description provided for @jobNotStarted.
  ///
  /// In en, this message translates to:
  /// **'Not started'**
  String get jobNotStarted;

  /// No description provided for @jobLoadFailed.
  ///
  /// In en, this message translates to:
  /// **'Could not load the job'**
  String get jobLoadFailed;

  /// No description provided for @durationSeconds.
  ///
  /// In en, this message translates to:
  /// **'{seconds}s'**
  String durationSeconds(int seconds);

  /// No description provided for @durationMinutes.
  ///
  /// In en, this message translates to:
  /// **'{minutes}m {seconds}s'**
  String durationMinutes(int minutes, int seconds);

  /// No description provided for @taskErrDeviceBusy.
  ///
  /// In en, this message translates to:
  /// **'Someone was using the device'**
  String get taskErrDeviceBusy;

  /// No description provided for @taskErrLeaseTimeout.
  ///
  /// In en, this message translates to:
  /// **'Timed out waiting for the device'**
  String get taskErrLeaseTimeout;

  /// No description provided for @taskErrForbidden.
  ///
  /// In en, this message translates to:
  /// **'Not allowed'**
  String get taskErrForbidden;

  /// No description provided for @taskErrUnsupported.
  ///
  /// In en, this message translates to:
  /// **'The device does not support this'**
  String get taskErrUnsupported;

  /// No description provided for @taskErrTimeout.
  ///
  /// In en, this message translates to:
  /// **'Timed out'**
  String get taskErrTimeout;

  /// No description provided for @taskErrStepFailed.
  ///
  /// In en, this message translates to:
  /// **'A step failed'**
  String get taskErrStepFailed;

  /// No description provided for @runStepScript.
  ///
  /// In en, this message translates to:
  /// **'Choose a script'**
  String get runStepScript;

  /// No description provided for @runStepDevices.
  ///
  /// In en, this message translates to:
  /// **'Choose devices'**
  String get runStepDevices;

  /// No description provided for @runSearchScripts.
  ///
  /// In en, this message translates to:
  /// **'Search scripts'**
  String get runSearchScripts;

  /// No description provided for @runNoScripts.
  ///
  /// In en, this message translates to:
  /// **'No published scripts yet'**
  String get runNoScripts;

  /// No description provided for @runNoScriptsBody.
  ///
  /// In en, this message translates to:
  /// **'Scripts published in the web console appear here'**
  String get runNoScriptsBody;

  /// No description provided for @runNext.
  ///
  /// In en, this message translates to:
  /// **'Next'**
  String get runNext;

  /// No description provided for @runSelectAll.
  ///
  /// In en, this message translates to:
  /// **'Select all'**
  String get runSelectAll;

  /// No description provided for @runClearAll.
  ///
  /// In en, this message translates to:
  /// **'Clear'**
  String get runClearAll;

  /// No description provided for @runNoDevices.
  ///
  /// In en, this message translates to:
  /// **'No idle devices'**
  String get runNoDevices;

  /// No description provided for @scriptVersion.
  ///
  /// In en, this message translates to:
  /// **'v{version}'**
  String scriptVersion(int version);

  /// No description provided for @agentGoalLabel.
  ///
  /// In en, this message translates to:
  /// **'What should it do?'**
  String get agentGoalLabel;

  /// No description provided for @agentGoalHint.
  ///
  /// In en, this message translates to:
  /// **'Open Settings and switch the language to English'**
  String get agentGoalHint;

  /// No description provided for @agentPickDevice.
  ///
  /// In en, this message translates to:
  /// **'On which device'**
  String get agentPickDevice;

  /// No description provided for @agentModel.
  ///
  /// In en, this message translates to:
  /// **'Model'**
  String get agentModel;

  /// No description provided for @agentStart.
  ///
  /// In en, this message translates to:
  /// **'Start'**
  String get agentStart;

  /// No description provided for @agentNoModels.
  ///
  /// In en, this message translates to:
  /// **'No Agent model is set up, or the platform is too old'**
  String get agentNoModels;

  /// No description provided for @agentStarted.
  ///
  /// In en, this message translates to:
  /// **'Agent started'**
  String get agentStarted;

  /// No description provided for @agentSteps.
  ///
  /// In en, this message translates to:
  /// **'Steps'**
  String get agentSteps;

  /// No description provided for @agentNoSteps.
  ///
  /// In en, this message translates to:
  /// **'The Agent has not acted yet'**
  String get agentNoSteps;

  /// No description provided for @agentCancel.
  ///
  /// In en, this message translates to:
  /// **'Stop task'**
  String get agentCancel;

  /// No description provided for @agentCancelTitle.
  ///
  /// In en, this message translates to:
  /// **'Stop this Agent task?'**
  String get agentCancelTitle;

  /// No description provided for @agentCancelBody.
  ///
  /// In en, this message translates to:
  /// **'The Agent stops after its current step'**
  String get agentCancelBody;

  /// No description provided for @agentCancelConfirm.
  ///
  /// In en, this message translates to:
  /// **'Stop'**
  String get agentCancelConfirm;

  /// No description provided for @agentTokens.
  ///
  /// In en, this message translates to:
  /// **'{count} tokens'**
  String agentTokens(int count);

  /// No description provided for @agentLoadFailed.
  ///
  /// In en, this message translates to:
  /// **'Could not load the Agent task'**
  String get agentLoadFailed;

  /// No description provided for @durationUnderSecond.
  ///
  /// In en, this message translates to:
  /// **'<1s'**
  String get durationUnderSecond;

  /// No description provided for @toolClearBody.
  ///
  /// In en, this message translates to:
  /// **'Clear data for {name}? This cannot be undone'**
  String toolClearBody(String name);

  /// No description provided for @screenshotShare.
  ///
  /// In en, this message translates to:
  /// **'Share screenshot'**
  String get screenshotShare;

  /// No description provided for @updateNewVersion.
  ///
  /// In en, this message translates to:
  /// **'New: {version}'**
  String updateNewVersion(String version);

  /// No description provided for @updateAvailableTitle.
  ///
  /// In en, this message translates to:
  /// **'Version {version} is available'**
  String updateAvailableTitle(String version);

  /// No description provided for @updateLater.
  ///
  /// In en, this message translates to:
  /// **'Later'**
  String get updateLater;

  /// No description provided for @agentThinking.
  ///
  /// In en, this message translates to:
  /// **'Thinking'**
  String get agentThinking;

  /// No description provided for @lockFailed.
  ///
  /// In en, this message translates to:
  /// **'Not recognized, try again'**
  String get lockFailed;

  /// No description provided for @lockLockedOut.
  ///
  /// In en, this message translates to:
  /// **'Too many attempts. Try later or sign out'**
  String get lockLockedOut;

  /// No description provided for @lockNotSetUp.
  ///
  /// In en, this message translates to:
  /// **'This phone has no screen lock or fingerprint, so App lock cannot be used'**
  String get lockNotSetUp;

  /// No description provided for @lockUnavailable.
  ///
  /// In en, this message translates to:
  /// **'Could not open the system prompt. You can sign out'**
  String get lockUnavailable;

  /// Always the endonym, in every locale
  ///
  /// In en, this message translates to:
  /// **'中文'**
  String get meLanguageChinese;

  /// Always the endonym, in every locale
  ///
  /// In en, this message translates to:
  /// **'English'**
  String get meLanguageEnglish;
}

class _AppLocalizationsDelegate
    extends LocalizationsDelegate<AppLocalizations> {
  const _AppLocalizationsDelegate();

  @override
  Future<AppLocalizations> load(Locale locale) {
    return SynchronousFuture<AppLocalizations>(lookupAppLocalizations(locale));
  }

  @override
  bool isSupported(Locale locale) =>
      <String>['en', 'zh'].contains(locale.languageCode);

  @override
  bool shouldReload(_AppLocalizationsDelegate old) => false;
}

AppLocalizations lookupAppLocalizations(Locale locale) {
  // Lookup logic when only language code is specified.
  switch (locale.languageCode) {
    case 'en':
      return AppLocalizationsEn();
    case 'zh':
      return AppLocalizationsZh();
  }

  throw FlutterError(
    'AppLocalizations.delegate failed to load unsupported locale "$locale". This is likely '
    'an issue with the localizations generation tool. Please file an issue '
    'on GitHub with a reproducible sample app and the gen-l10n configuration '
    'that was used.',
  );
}
