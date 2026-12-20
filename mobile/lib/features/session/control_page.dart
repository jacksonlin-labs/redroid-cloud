import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/low_latency_wifi.dart';
import 'package:redroid_mobile/core/http/platform_http.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/prefs/profile_prefs.dart';
import 'package:redroid_mobile/core/security/app_lock.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/security/secure_screen.dart';
import 'package:redroid_mobile/core/security/watermark.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/detail/detail_action.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_controller.dart';
import 'package:redroid_mobile/features/session/debug_panel.dart';
import 'package:redroid_mobile/features/session/control/control_coach.dart';
import 'package:redroid_mobile/features/session/control/switch_sheet.dart';
import 'package:redroid_mobile/features/session/control/tool_panel.dart';
import 'package:redroid_mobile/features/session/revoked_dialog.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/shell/app_shell.dart';
import 'package:redroid_mobile/features/tools/app_manager/app_manager.dart';
import 'package:redroid_mobile/features/tools/clipboard_log.dart';
import 'package:redroid_mobile/features/tools/file_upload.dart';
import 'package:redroid_mobile/features/tools/control_ws.dart';
import 'package:redroid_mobile/features/tools/screenshot_preview.dart';
import 'package:redroid_mobile/features/tools/screenshot_share.dart';
import 'package:redroid_mobile/features/tools/tool_sheets.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/features/session/status_bar.dart';
import 'package:redroid_mobile/features/stream/auto_quality.dart';
import 'package:redroid_mobile/features/stream/clipboard_sync.dart';
import 'package:redroid_mobile/features/stream/debug_stats.dart';
import 'package:redroid_mobile/features/stream/keyboard_bridge.dart';
import 'package:redroid_mobile/features/stream/nav/nav_chrome.dart';
import 'package:redroid_mobile/features/stream/nav/nav_mode.dart';
import 'package:redroid_mobile/features/stream/nav_bar.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';
import 'package:redroid_mobile/features/stream/touch_layer.dart';
import 'package:redroid_mobile/features/stream/video_surface.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart' as rc;

abstract class ScreenWake {
  Future<void> enable();
  Future<void> disable();
}

/// Keeps the screen on and the Wi-Fi radio out of power save for as long as
/// the control page is up.
class PluginScreenWake implements ScreenWake {
  @override
  Future<void> enable() async {
    await LowLatencyWifi.acquire();
    await WakelockPlus.enable();
  }

  @override
  Future<void> disable() async {
    await LowLatencyWifi.release();
    await WakelockPlus.disable();
  }
}

final Provider<ScreenWake> screenWakeProvider = Provider<ScreenWake>((Ref ref) {
  return PluginScreenWake();
});

List<DeviceOrientation> orientationsForVideo(int width, int height) {
  if (width > height) {
    return const <DeviceOrientation>[
      DeviceOrientation.landscapeLeft,
      DeviceOrientation.landscapeRight,
    ];
  }
  return const <DeviceOrientation>[DeviceOrientation.portraitUp];
}

abstract class OrientationLock {
  Future<void> apply(int width, int height);
  Future<void> restorePortrait();
}

class SystemOrientationLock implements OrientationLock {
  @override
  Future<void> apply(int width, int height) {
    return SystemChrome.setPreferredOrientations(
      orientationsForVideo(width, height),
    );
  }

  @override
  Future<void> restorePortrait() {
    return SystemChrome.setPreferredOrientations(orientationsForVideo(0, 1));
  }
}

final Provider<OrientationLock> orientationLockProvider =
    Provider<OrientationLock>((Ref ref) => SystemOrientationLock());

class ControlPage extends ConsumerStatefulWidget {
  const ControlPage({required this.instanceId, this.tool, super.key});

  final String instanceId;

  /// A detail-page quick action, run once when the stream is up.
  final QuickAction? tool;

  @override
  ConsumerState<ControlPage> createState() => _ControlPageState();
}

class _ControlPageState extends ConsumerState<ControlPage> {
  ScreenWake? _wake;
  OrientationLock? _orientation;
  SessionController? _session;
  final NavKeys _keys = NavKeys();
  final ClipboardSync _clipboard = ClipboardSync();
  final LocalClipboard _localClipboard = SystemClipboard();
  VoidCallback _showKeyboard = _noop;
  bool _debug = false;
  bool _skipOrientation = false;
  bool _coach = false;
  NavMode _navMode = NavMode.bar;
  late final AutoQuality _quality;
  final ClipboardLog _clips = ClipboardLog();
  ControlWsClient? _tools;
  bool _channelClosed = false;
  QuickAction? _pendingTool;

  /// Set while stepping out after a reboot, so the "released" listener does
  /// not also send the user to the device list.
  bool _leavingForReboot = false;

  @override
  void initState() {
    super.initState();
    _quality = AutoQuality(
      profile: ref.read(sessionControllerProvider).profile,
    );
    final SessionController session = ref.read(
      sessionControllerProvider.notifier,
    );
    _session = session;
    _pendingTool = widget.tool;
    unawaited(
      SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky),
    );
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final ScreenWake wake = ref.read(screenWakeProvider);
      final OrientationLock orientation = ref.read(orientationLockProvider);
      _wake = wake;
      _orientation = orientation;
      unawaited(wake.enable());
      _skipOrientation = !locksOrientation(
        MediaQuery.sizeOf(context).shortestSide,
      );
      unawaited(_loadNavMode());
      session.bindDeviceClipboard((String text) {
        final String local = _clipboard.receiveDevice(text);
        _clips.add(local);
        unawaited(_localClipboard.write(local));
      });
    });
  }

  @override
  void dispose() {
    final SessionController? session = _session;
    if (session != null) session.bindDeviceClipboard(null);
    final ScreenWake? wake = _wake;
    final OrientationLock? orientation = _orientation;
    if (wake != null) unawaited(wake.disable());
    if (orientation != null && !_skipOrientation) {
      unawaited(orientation.restorePortrait());
    }
    final ControlWsClient? tools = _tools;
    _tools = null;
    if (tools != null) unawaited(tools.close());
    unawaited(SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge));
    super.dispose();
  }

  Future<void> _send(rc.RcMessage message) {
    return ref.read(sessionControllerProvider.notifier).sendInput(message);
  }

  void _openKeyboard() {
    _showKeyboard();
  }

  Future<void> _loadNavMode() async {
    final ProfilePrefs prefs = ProfilePrefs(ref.read(secureStoreProvider));
    final String id = prefProfileId(ref.read(activeProfileIdProvider));
    final String? stored = await prefs.read(id, 'navMode');
    final String? seen = await prefs.read(id, 'coachSeen');
    final StreamProfile? preferred = streamProfileForPref(
      await prefs.read(id, 'quality'),
    );
    if (!mounted) return;
    // "Me → default quality": a fixed profile turns automatic off.
    if (preferred != null && _quality.automatic) {
      _quality.selectManual(preferred);
      if (preferred != ref.read(sessionControllerProvider).profile) {
        unawaited(
          ref.read(sessionControllerProvider.notifier).switchProfile(preferred),
        );
      }
    }
    setState(() {
      _navMode = navModeOf(stored);
      _coach = seen != '1';
    });
  }

  Future<void> _saveNavMode(NavMode mode) async {
    setState(() => _navMode = mode);
    final ProfilePrefs prefs = ProfilePrefs(ref.read(secureStoreProvider));
    await prefs.write(
      prefProfileId(ref.read(activeProfileIdProvider)),
      'navMode',
      navModeName(mode),
    );
  }

  bool _landscape(BuildContext context, SessionView view) {
    final Size size = MediaQuery.sizeOf(context);
    if (!locksOrientation(size.shortestSide)) return size.width >= size.height;
    return view.videoWidth > view.videoHeight;
  }

  Future<void> _paste() async {
    final String text = await _localClipboard.read();
    final rc.ClipboardSet? message = _clipboard.pasteLocal(text);
    if (message == null) return;
    await _send(message);
  }

  /// Flash, then a corner preview; the system share sheet only when the
  /// preview is tapped (02 §5.10).
  Future<void> _shareFrame() async {
    await shareCapturedFrame(
      capture: () =>
          ref.read(sessionControllerProvider.notifier).captureFrame(),
      share: (Uint8List bytes) async {
        if (!mounted) return;
        await showScreenshotPreview(
          context,
          bytes,
          shareLabel: AppLocalizations.of(context).screenshotShare,
          onShare: () async {
            final Directory dir = await getTemporaryDirectory();
            final File file = File('${dir.path}/cloud-frame.png');
            await file.writeAsBytes(bytes, flush: true);
            await SharePlus.instance.share(
              ShareParams(files: <XFile>[XFile(file.path)]),
            );
          },
        );
      },
    );
  }

  void _openClipboard() {
    unawaited(
      showModalBottomSheet<void>(
        context: context,
        builder: (BuildContext sheetContext) {
          return ClipboardPanel(
            log: _clips,
            onPasteLocal: () {
              Navigator.of(sheetContext).pop();
              unawaited(_paste());
            },
            onCopy: (String text) {
              unawaited(_localClipboard.write(text));
            },
          );
        },
      ),
    );
  }

  void _openLink() {
    unawaited(
      showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        builder: (BuildContext sheetContext) {
          return OpenLinkSheet(
            onOpen: (String url) {
              Navigator.of(sheetContext).pop();
              unawaited(
                _command('url.open', <String, Object?>{
                  'url': url,
                  'browser': null,
                }),
              );
            },
          );
        },
      ),
    );
  }

  Future<void> _reboot() async {
    final bool accepted = await confirmReboot(context);
    if (!accepted || !mounted) return;
    final ToolResult<Map<String, Object?>> result = await _command(
      'device.reboot',
      <String, Object?>{'confirm': 'ANDROID_REBOOT'},
    );
    if (result is! ToolOk<Map<String, Object?>> || !mounted) return;
    // The platform ends the control session when the phone drops off for
    // the reboot, so give it back now and step out instead of spending the
    // reconnect attempts on a booting phone.
    final ScaffoldMessengerState messenger = ScaffoldMessenger.of(context);
    final String rebooting = AppLocalizations.of(context).toolRebooting;
    _leavingForReboot = true;
    await ref.read(sessionControllerProvider.notifier).release();
    if (!mounted) return;
    unawaited(ref.read(devicesControllerProvider.notifier).retry());
    context.go('/devices/${widget.instanceId}');
    messenger.showSnackBar(SnackBar(content: Text(rebooting)));
  }

  Future<ToolResult<Map<String, Object?>>> _tool(
    String type,
    Map<String, Object?> payload, {
    Duration? timeout,
  }) async {
    final SessionView view = ref.read(sessionControllerProvider);
    final String? sessionId = view.controlSessionId;
    if (view.snapshot.phase != SessionPhase.streaming || sessionId == null) {
      if (mounted) setState(() => _channelClosed = true);
      return ToolFailed<Map<String, Object?>>('TOOL_CHANNEL_CLOSED');
    }
    try {
      final ControlWsClient? existing = _tools;
      final ControlWsClient client = (existing != null && !existing.closed)
          ? existing
          : await _openTools(sessionId);
      _tools = client;
      if (_channelClosed && mounted) setState(() => _channelClosed = false);
      final ToolResult<Map<String, Object?>> result = await client.send(
        type,
        payload,
        timeout: timeout,
      );
      if (result is ToolFailed<Map<String, Object?>> &&
          result.code == 'TOOL_CHANNEL_CLOSED' &&
          mounted) {
        _tools = null;
        setState(() => _channelClosed = true);
      }
      return result;
    } on ApiCallException catch (error) {
      _tools = null;
      _toast(error.message);
      if (mounted) setState(() => _channelClosed = true);
      return ToolFailed<Map<String, Object?>>(
        error.code ?? 'TOOL_CHANNEL_CLOSED',
      );
    } on IOException catch (error) {
      _tools = null;
      if (mounted) {
        _toast(messageForTransportError(AppLocalizations.of(context), error));
        setState(() => _channelClosed = true);
      }
      return ToolFailed<Map<String, Object?>>('TOOL_CHANNEL_CLOSED');
    }
  }

  void _toast(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  /// Runs a tool command and says so when it fails.
  Future<ToolResult<Map<String, Object?>>> _command(
    String type,
    Map<String, Object?> payload,
  ) async {
    final ToolResult<Map<String, Object?>> result = await _tool(type, payload);
    if (result is ToolFailed<Map<String, Object?>> &&
        result.code != 'TOOL_CHANNEL_CLOSED' &&
        mounted) {
      _toast(messageForApiCode(AppLocalizations.of(context), result.code));
    }
    return result;
  }

  Future<void> _openApps(Capabilities caps) async {
    final ToolResult<Map<String, Object?>> result = await _command(
      'apps.list',
      <String, Object?>{'cursor': 0, 'limit': 200},
    );
    if (result is! ToolOk<Map<String, Object?>> || !mounted) return;
    final List<InstalledApp> apps = parseInstalledApps(result.value);
    if (!mounted) return;
    Future<bool> appCommand(String type, InstalledApp app) async =>
        await _command(type, <String, Object?>{
          'packageName': app.packageName,
          if (type == 'app.launch') 'activity': null,
        }) is ToolOk<Map<String, Object?>>;
    unawaited(
      showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        backgroundColor: Colors.transparent,
        builder: (BuildContext sheetContext) {
          return ToolPanelSheet(
            title: AppLocalizations.of(context).detailApps,
            child: AppManagerSheet(
              apps: apps,
              onLaunch: (InstalledApp app) async {
                final bool ok = await appCommand('app.launch', app);
                // Opening an app is for looking at it: get the sheet out of
                // the way.
                if (ok && sheetContext.mounted) {
                  Navigator.of(sheetContext).pop();
                }
                return ok;
              },
              onStop: (InstalledApp app) => appCommand('app.stop', app),
              onUninstall: (InstalledApp app) =>
                  appCommand('app.uninstall', app),
              onClear: caps.canClearAppData
                  ? (InstalledApp app) => appCommand('app.clear-data', app)
                  : null,
            ),
          );
        },
      ),
    );
  }

  Future<void> _pickAndSend({required bool apk}) async {
    final PlatformFile? picked = await FilePicker.pickFile(
      type: apk ? FileType.custom : FileType.any,
      allowedExtensions: apk ? <String>['apk'] : null,
    );
    final String? path = picked?.path;
    final String name = picked?.name ?? '';
    if (path == null || name.isEmpty || !mounted) return;
    final String? sessionId = ref
        .read(sessionControllerProvider)
        .controlSessionId;
    if (sessionId == null) return;
    final File file = File(path);
    final int length = await file.length();
    if (!mounted) return;
    final AppLocalizations l10n = AppLocalizations.of(context);
    String? ticket;
    final ContentUpload upload = ContentUpload(
      open:
          ({
            required String path,
            required int length,
            required Map<String, String> headers,
          }) {
            return _openUpload(path, length, headers, ticket ?? '');
          },
    );
    final ValueNotifier<_UploadView> view = ValueNotifier<_UploadView>(
      const _UploadView(),
    );
    final String directory = remoteDirFor(name);
    unawaited(
      showModalBottomSheet<void>(
        context: context,
        isDismissible: false,
        builder: (BuildContext sheetContext) {
          return ValueListenableBuilder<_UploadView>(
            valueListenable: view,
            builder: (BuildContext context, _UploadView state, Widget? _) {
              return UploadProgressSheet(
                sent: state.sent,
                total: length,
                phase: state.phase,
                savedPath: state.savedPath,
                error: state.error,
                onCancel: () {
                  upload.cancel();
                  Navigator.of(sheetContext).pop();
                },
                onClose: () => Navigator.of(sheetContext).pop(),
              );
            },
          );
        },
      ),
    );
    void fail(String reason) {
      view.value = view.value.copyWith(
        phase: UploadPhase.failed,
        error: reason,
      );
    }

    try {
      // The bridge takes a Bearer caller's control ticket from ?ticket=
      // (bearer-session.ts); one ticket per upload.
      ticket = await issueControlTicket(
        client: ref.read(sessionClientProvider),
        sessionId: sessionId,
        capabilities: <String>[apk ? 'apps.install' : 'files.upload'],
      );
      final Map<String, Object?>? data = await upload.send(
        path: '/bridge/v1/control/$sessionId/${apk ? 'apk' : 'file'}',
        fileName: name,
        length: length,
        bytes: file.openRead(),
        targetDir: apk ? null : directory,
        apk: apk,
        onProgress: (int done, int total) {
          view.value = view.value.copyWith(sent: done);
        },
      );
      if (data == null) return;
      if (!apk) {
        final Object? saved = data['path'];
        view.value = view.value.copyWith(
          phase: UploadPhase.done,
          savedPath: saved is String ? saved : '$directory/$name',
        );
        return;
      }
      final Object? uploadRef = data['uploadRef'];
      if (uploadRef is! String || uploadRef.isEmpty) {
        fail(messageForApiCode(l10n, 'STF_COMMAND_FAILED'));
        return;
      }
      view.value = view.value.copyWith(phase: UploadPhase.installing);
      // Acknowledged only when `pm install` returns, like the web console.
      final ToolResult<Map<String, Object?>> installed = await _tool(
        'app.install',
        <String, Object?>{'uploadRef': uploadRef},
        timeout: const Duration(minutes: 10),
      );
      if (installed is ToolFailed<Map<String, Object?>>) {
        fail(messageForApiCode(l10n, installed.code));
        return;
      }
      view.value = view.value.copyWith(phase: UploadPhase.done);
    } on UploadFailed catch (error) {
      fail(messageForApiCode(l10n, error.code));
    } on ApiCallException catch (error) {
      fail(error.message);
    } on FormatException {
      fail(messageForApiCode(l10n, 'VALIDATION_FAILED'));
    } on IOException catch (error) {
      fail(messageForTransportError(l10n, error));
    }
  }

  Future<UploadBody> _openUpload(
    String path,
    int length,
    Map<String, String> headers,
    String ticket,
  ) async {
    final ProfileRepository profiles = ProfileRepository(
      ref.read(secureStoreProvider),
    );
    final ServerProfile? profile = await profiles.active();
    final String? token = ref
        .read(sessionClientProvider)
        .credentials
        .sessionToken;
    if (profile == null || token == null || token.isEmpty) {
      throw StateError('no profile');
    }
    final String? pem = await profiles.readAnchor(profile.id);
    final HttpClient httpClient = PlatformHttp.forProfile(
      profile,
      anchorPem: pem == null ? null : Uint8List.fromList(utf8.encode(pem)),
    );
    final HttpClientRequest request = await httpClient.postUrl(
      profile.origin.replace(
        path: path,
        queryParameters: <String, String>{'ticket': ticket},
      ),
    );
    request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
    for (final MapEntry<String, String> entry in headers.entries) {
      request.headers.set(entry.key, entry.value);
    }
    return HttpUploadBody(request);
  }

  Future<ControlWsClient> _openTools(String sessionId) async {
    final ProfileRepository profiles = ProfileRepository(
      ref.read(secureStoreProvider),
    );
    final ServerProfile? profile = await profiles.active();
    if (profile == null) throw StateError('no profile');
    final String? pem = await profiles.readAnchor(profile.id);
    return openControlWs(
      client: ref.read(sessionClientProvider),
      profile: profile,
      sessionId: sessionId,
      capabilities: ref.read(capabilitiesProvider).toolTicketCapabilities,
      anchorPem: pem == null ? null : Uint8List.fromList(utf8.encode(pem)),
    );
  }

  void _openMore() {
    final SessionView current = ref.read(sessionControllerProvider);
    final Capabilities caps = ref.read(capabilitiesProvider);
    unawaited(
      showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        backgroundColor: Colors.transparent,
        builder: (BuildContext sheetContext) {
          return StatefulBuilder(
            builder: (BuildContext context, StateSetter setSheet) {
              return ToolPanelSheet(
                child: ToolPanel(
                  delayMs: current.delayMs,
                  onKeyboard: () {
                    Navigator.of(sheetContext).pop();
                    _openKeyboard();
                  },
                  profile: current.profile,
                  soundOn: current.soundOn,
                  debugOn: _debug,
                  navMode: _navMode,
                  automatic: _quality.automatic,
                  onAutomatic: () {
                    _quality.profile = current.profile;
                    _quality.enableAutomatic();
                    setState(() {});
                    setSheet(() {});
                  },
                  onNavMode: (NavMode mode) {
                    unawaited(_saveNavMode(mode));
                  },
                  onProfile: (StreamProfile next) {
                    _quality.selectManual(next);
                    Navigator.of(sheetContext).pop();
                    unawaited(
                      ref
                          .read(sessionControllerProvider.notifier)
                          .switchProfile(next),
                    );
                  },
                  onSound: (bool on) {
                    unawaited(
                      ref.read(sessionControllerProvider.notifier).setSound(on),
                    );
                  },
                  onVolumeUp: () =>
                      unawaited(_send(_keys.hardware(keycodeVolumeUp))),
                  onVolumeDown: () =>
                      unawaited(_send(_keys.hardware(keycodeVolumeDown))),
                  onPower: () => unawaited(_send(_keys.hardware(keycodePower))),
                  onPaste: () => unawaited(_paste()),
                  onDebug: (bool on) {
                    setState(() => _debug = on);
                  },
                  onSwitchDevice: () {
                    Navigator.of(sheetContext).pop();
                    _openSwitch();
                  },
                  onScreenshot: () {
                    Navigator.of(sheetContext).pop();
                    unawaited(_shareFrame());
                  },
                  onClipboard: () {
                    Navigator.of(sheetContext).pop();
                    _openClipboard();
                  },
                  onOpenLink: caps.canOpenUrl
                      ? () {
                          Navigator.of(sheetContext).pop();
                          _openLink();
                        }
                      : null,
                  onReboot: caps.canReboot
                      ? () {
                          Navigator.of(sheetContext).pop();
                          unawaited(_reboot());
                        }
                      : null,
                  onInstall: caps.canInstallApk
                      ? () {
                          Navigator.of(sheetContext).pop();
                          unawaited(_pickAndSend(apk: true));
                        }
                      : null,
                  onUpload: caps.canUploadFile
                      ? () {
                          Navigator.of(sheetContext).pop();
                          unawaited(_pickAndSend(apk: false));
                        }
                      : null,
                  onApps: caps.canManageApps
                      ? () {
                          Navigator.of(sheetContext).pop();
                          unawaited(_openApps(caps));
                        }
                      : null,
                  channelClosed: _channelClosed,
                  onRetryChannel: () {
                    setState(() => _channelClosed = false);
                    _tools = null;
                  },
                  onDisconnect: () {
                    Navigator.of(sheetContext).pop();
                    unawaited(
                      ref.read(sessionControllerProvider.notifier).disconnect(),
                    );
                  },
                  onRelease: () {
                    Navigator.of(sheetContext).pop();
                    unawaited(
                      ref.read(sessionControllerProvider.notifier).release(),
                    );
                  },
                ),
              );
            },
          );
        },
      ),
    );
  }

  void _runQuickAction(QuickAction action) {
    final Capabilities caps = ref.read(capabilitiesProvider);
    switch (action) {
      case QuickAction.install:
        if (caps.canInstallApk) unawaited(_pickAndSend(apk: true));
      case QuickAction.upload:
        if (caps.canUploadFile) unawaited(_pickAndSend(apk: false));
      case QuickAction.apps:
        if (caps.canManageApps) unawaited(_openApps(caps));
      case QuickAction.reboot:
        if (caps.canReboot) unawaited(_reboot());
    }
  }

  void _openSwitch() {
    final DevicesState? data = ref
        .read(devicesControllerProvider)
        .asData
        ?.value;
    final List<DeviceRow> rows = data?.rows ?? const <DeviceRow>[];
    String currentName = widget.instanceId;
    for (final DeviceRow row in rows) {
      if (row.id == widget.instanceId) currentName = row.displayName;
    }
    unawaited(
      showModalBottomSheet<void>(
        context: context,
        builder: (BuildContext sheetContext) {
          return SwitchDeviceSheet(
            currentName: currentName,
            devices: switchableDevices(rows, widget.instanceId),
            onSwitch: (String id) {
              Navigator.of(sheetContext).pop();
              context.go('/devices/$id/connect');
            },
          );
        },
      ),
    );
  }

  String _deviceName() {
    final AsyncValue<DevicesState> devices = ref.watch(
      devicesControllerProvider,
    );
    final DevicesState? data = devices.asData?.value;
    if (data == null) return widget.instanceId;
    for (final DeviceRow row in data.rows) {
      if (row.id == widget.instanceId) return row.displayName;
    }
    return widget.instanceId;
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final SessionView view = ref.watch(sessionControllerProvider);
    // A release the user asked for ends on the device list, not on an error.
    ref.listen(sessionControllerProvider, (
      SessionView? previous,
      SessionView next,
    ) {
      if (previous?.snapshot.phase == SessionPhase.ended) return;
      if (next.snapshot.phase == SessionPhase.ended &&
          next.snapshot.endReason == 'released' &&
          !_leavingForReboot) {
        context.go('/devices');
      }
      if (next.snapshot.phase == SessionPhase.held ||
          next.snapshot.phase == SessionPhase.idle ||
          next.snapshot.phase == SessionPhase.ended) {
        final ControlWsClient? tools = _tools;
        _tools = null;
        if (tools != null) unawaited(tools.close());
      }
    });
    ref.listen(sessionControllerProvider, (
      SessionView? previous,
      SessionView next,
    ) {
      if (previous?.debug.sampleSeq == next.debug.sampleSeq) return;
      if (!_quality.automatic) return;
      if (next.snapshot.phase != SessionPhase.streaming) return;
      final DebugStats stats = next.debug;
      final StreamProfile before = _quality.profile;
      final StreamProfile decided = _quality.consider(
        QualityWindow(
          lossPct: stats.lossPct,
          rttMs: stats.latestRtt,
          fps: stats.fps.toDouble(),
        ),
        DateTime.now(),
      );
      if (decided == before) return;
      unawaited(
        ref.read(sessionControllerProvider.notifier).switchProfile(decided),
      );
    });
    ref.listen(sessionControllerProvider, (
      SessionView? previous,
      SessionView next,
    ) {
      if (previous?.videoWidth == next.videoWidth &&
          previous?.videoHeight == next.videoHeight) {
        return;
      }
      if (next.videoWidth <= 0 || next.videoHeight <= 0) return;
      if (!locksOrientation(MediaQuery.sizeOf(context).shortestSide)) return;
      unawaited(
        ref
            .read(orientationLockProvider)
            .apply(next.videoWidth, next.videoHeight),
      );
    });
    if (_pendingTool != null && view.snapshot.phase == SessionPhase.streaming) {
      final QuickAction action = _pendingTool!;
      _pendingTool = null;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _runQuickAction(action);
      });
    }
    final SessionPhase phase = view.snapshot.phase;
    final Rect content = ref.watch(contentRectProvider);
    final bool switching =
        (phase == SessionPhase.negotiating ||
            phase == SessionPhase.connecting) &&
        view.videoWidth > 0;
    final bool revoked = showsRevokedDialog(view.snapshot.endReason);
    return PopScope<Object?>(
      canPop: false,
      onPopInvokedWithResult: (bool didPop, Object? result) {
        if (didPop) return;
        // Once the session is over there is no cloud phone to send BACK to;
        // back must leave the page instead of trapping the user on it.
        if (phase == SessionPhase.ended || phase == SessionPhase.idle) {
          context.go('/devices');
          return;
        }
        unawaited(_send(_keys.back()));
      },
      child: Scaffold(
        backgroundColor: RcPalette.streamCanvas,
        resizeToAvoidBottomInset: false,
        body: Stack(
          fit: StackFit.expand,
          children: <Widget>[
            VideoSurface(
              video: view.video ?? const SizedBox.expand(),
              videoSize: Size(
                view.videoWidth.toDouble(),
                view.videoHeight.toDouble(),
              ),
              onRect: (Rect rect) {
                ref.read(contentRectProvider.notifier).update(rect);
              },
            ),
            if (!content.isEmpty)
              Positioned.fromRect(
                rect: content,
                child: TouchLayer(
                  content: content,
                  epoch: view.epoch,
                  onSend: (message) {
                    return ref
                        .read(sessionControllerProvider.notifier)
                        .sendInput(message);
                  },
                  // TouchLayer calls this from its dispose(), when this
                  // page is being torn down too and `ref` may no longer be
                  // used; the controller cached in initState is still valid.
                  onBindCancel: (Future<void> Function()? cancel) {
                    _session?.bindPointerCancel(cancel);
                  },
                ),
              ),
            if (ref.watch(mobilePolicyProvider).watermark)
              LiveWatermark(
                username:
                    ref.watch(authControllerProvider).asData?.value.username ??
                    '',
              ),
            if (phase == SessionPhase.reconnecting || switching)
              ColoredBox(
                color: RcPalette.streamOverlay,
                child: Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: <Widget>[
                      const SizedBox(
                        key: Key('reconnect-spinner'),
                        width: 28,
                        height: 28,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      ),
                      const SizedBox(height: 12),
                      Text(
                        phase == SessionPhase.reconnecting
                            ? l10n.connectReconnecting(
                                view.snapshot.reconnectAttempt,
                              )
                            : l10n.qualitySwitching,
                        style: const TextStyle(
                          color: RcPalette.streamOnOverlay,
                          fontSize: 16,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            if (phase == SessionPhase.held)
              Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: <Widget>[
                    Text(
                      l10n.connectHeld,
                      style: const TextStyle(
                        color: RcPalette.streamOnOverlay,
                        fontSize: 16,
                      ),
                    ),
                    const SizedBox(height: 16),
                    FilledButton(
                      key: const Key('held-continue'),
                      onPressed: () {
                        unawaited(
                          ref
                              .read(sessionControllerProvider.notifier)
                              .continueSession(),
                        );
                      },
                      child: Text(l10n.connectContinue),
                    ),
                    TextButton(
                      key: const Key('held-back'),
                      onPressed: () => context.go('/devices'),
                      style: TextButton.styleFrom(
                        foregroundColor: RcPalette.streamOnOverlay,
                      ),
                      child: Text(l10n.connectBackToList),
                    ),
                  ],
                ),
              ),
            if (phase == SessionPhase.ended && revoked)
              Center(
                child: RevokedDialog(
                  reason:
                      view.failureMessage ??
                      messageForApiCode(
                        AppLocalizations.of(context),
                        view.snapshot.endReason,
                      ),
                  onBack: () => context.go('/devices'),
                ),
              )
            else if (phase == SessionPhase.ended)
              Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: <Widget>[
                    Text(
                      view.failureMessage ??
                          messageForApiCode(
                            AppLocalizations.of(context),
                            view.snapshot.endReason,
                          ),
                      style: const TextStyle(
                        color: RcPalette.streamOnOverlay,
                        fontSize: 16,
                      ),
                      textAlign: TextAlign.center,
                    ),
                    TextButton(
                      onPressed: () => context.go('/devices'),
                      child: Text(l10n.connectBack),
                    ),
                  ],
                ),
              ),
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              child: StreamStatusBar(
                deviceName: _deviceName(),
                delayMs: view.delayMs,
                profile: view.profile,
                soundOn: view.soundOn,
                automatic: _quality.automatic,
                onBack: () {
                  unawaited(
                    ref.read(sessionControllerProvider.notifier).disconnect(),
                  );
                  context.go('/devices/${widget.instanceId}');
                },
                onTools: _openMore,
              ),
            ),
            if (_debug)
              Positioned(
                left: 12,
                top: 36,
                child: DebugPanel(
                  stats: view.debug,
                  onCopy: (String text) {
                    unawaited(_localClipboard.write(text));
                  },
                ),
              ),
            NavChrome(
              mode: _navMode,
              landscape: _landscape(context, view),
              onBack: () => unawaited(_send(_keys.back())),
              onHome: () => unawaited(_send(_keys.home())),
              onRecents: () => unawaited(_send(_keys.recents())),
              onKeyboard: _openKeyboard,
              onMore: _openMore,
            ),
            HiddenKeyboard(
              onSend: _send,
              onBindShow: (VoidCallback show) {
                _showKeyboard = show;
              },
            ),
            if (_coach)
              ControlCoach(
                onFinished: () {
                  setState(() => _coach = false);
                  unawaited(
                    ProfilePrefs(ref.read(secureStoreProvider)).write(
                      prefProfileId(ref.read(activeProfileIdProvider)),
                      'coachSeen',
                      '1',
                    ),
                  );
                },
              ),
            if (ref.watch(screenCapturedProvider))
              CaptureShield(message: l10n.screenCaptured),
          ],
        ),
      ),
    );
  }
}

void _noop() {}

class _UploadView {
  const _UploadView({
    this.sent = 0,
    this.phase = UploadPhase.uploading,
    this.savedPath,
    this.error,
  });

  final int sent;
  final UploadPhase phase;
  final String? savedPath;
  final String? error;

  _UploadView copyWith({
    int? sent,
    UploadPhase? phase,
    String? savedPath,
    String? error,
  }) {
    return _UploadView(
      sent: sent ?? this.sent,
      phase: phase ?? this.phase,
      savedPath: savedPath ?? this.savedPath,
      error: error ?? this.error,
    );
  }
}
