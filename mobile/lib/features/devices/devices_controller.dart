import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_repository.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

class DevicesState {
  const DevicesState({required this.rows, this.errorMessage});

  final List<DeviceRow> rows;
  final String? errorMessage;
}

final Provider<DevicesRepository> devicesRepositoryProvider =
    Provider<DevicesRepository>((Ref ref) {
      return DevicesRepository(client: ref.watch(sessionClientProvider));
    });

class DevicesForeground extends Notifier<bool> {
  @override
  bool build() => true;

  void update(bool foreground) {
    state = foreground;
  }
}

final NotifierProvider<DevicesForeground, bool> devicesForegroundProvider =
    NotifierProvider<DevicesForeground, bool>(DevicesForeground.new);

final AsyncNotifierProvider<DevicesController, DevicesState>
devicesControllerProvider =
    AsyncNotifierProvider<DevicesController, DevicesState>(
      DevicesController.new,
      isAutoDispose: true,
    );

class DevicesController extends AsyncNotifier<DevicesState> {
  Timer? _timer;

  @override
  Future<DevicesState> build() async {
    ref.watch(activeProfileIdProvider);
    ref.onDispose(() {
      _timer?.cancel();
    });
    final DevicesState loaded = await _load();
    _armTimer();
    return loaded;
  }

  /// Frees a device this user holds from another sign-in, then reloads.
  Future<void> releaseElsewhere(String sessionId) async {
    await ref.read(devicesRepositoryProvider).releaseControlSession(sessionId);
    await ref.read(sessionClientProvider).untrackControlSession(sessionId);
    state = await AsyncValue.guard(_load);
  }

  /// A session this phone opened before the App restarted cannot be resumed
  /// by the new web session: release it first, quietly (it is ours).
  Future<void> releaseInherited(DeviceRow row) async {
    final String? sessionId = row.elsewhereSessionId;
    if (!row.selfHere || sessionId == null) return;
    await releaseElsewhere(sessionId);
  }

  Future<void> retry() async {
    state = const AsyncLoading<DevicesState>();
    state = await AsyncValue.guard(_load);
    if (!state.hasError) _armTimer();
  }

  Future<DevicesState> _load() async {
    try {
      final List<DeviceRow> rows = await ref
          .read(devicesRepositoryProvider)
          .load();
      return DevicesState(rows: rows);
    } on SessionLostException {
      rethrow;
    } on ApiCallException catch (error) {
      return DevicesState(
        rows: const <DeviceRow>[],
        errorMessage: error.message,
      );
    } catch (error) {
      return DevicesState(
        rows: const <DeviceRow>[],
        errorMessage: messageForTransportError(L10n.active, error),
      );
    }
  }

  void _armTimer() {
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 15), (Timer timer) {
      if (!ref.mounted) return;
      if (!ref.read(devicesForegroundProvider)) return;
      unawaited(_refreshQuietly());
    });
  }

  Future<void> _refreshQuietly() async {
    try {
      final DevicesState next = await _load();
      if (!ref.mounted) return;
      state = AsyncData<DevicesState>(next);
    } on SessionLostException {
      if (!ref.mounted) return;
      state = AsyncError<DevicesState>(
        SessionLostException(),
        StackTrace.current,
      );
    }
  }
}
