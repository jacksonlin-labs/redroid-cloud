import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/me/mobile_device.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

final RegExp _tokenIdPattern = RegExp(
  r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
);

class LoginDevicesRepository {
  LoginDevicesRepository({required this.client});

  final SessionClient client;

  Future<List<MobileDevice>> list() async {
    final response = await client.send(
      method: 'GET',
      path: '/api/v1/auth/mobile/devices',
    );
    if (response.statusCode != 200) {
      throw exceptionForResponse(L10n.active, response);
    }
    final Object? decoded = decodeJson(response.body);
    final List<Object?> items = decoded is List
        ? List<Object?>.from(decoded)
        : jsonList(jsonMap(decoded)['data']);
    return <MobileDevice>[
      for (final Object? item in items) MobileDevice.fromJson(jsonMap(item)),
    ];
  }

  Future<void> revoke(String tokenId) async {
    if (!_tokenIdPattern.hasMatch(tokenId)) {
      throw const FormatException('tokenId');
    }
    final response = await client.send(
      method: 'DELETE',
      path: '/api/v1/auth/mobile/devices/$tokenId',
    );
    if (response.statusCode == 204 || response.statusCode == 200) return;
    throw exceptionForResponse(L10n.active, response);
  }
}

final Provider<LoginDevicesRepository> loginDevicesRepositoryProvider =
    Provider<LoginDevicesRepository>((Ref ref) {
      return LoginDevicesRepository(client: ref.watch(sessionClientProvider));
    });

class LoginDevicesController extends AsyncNotifier<List<MobileDevice>> {
  @override
  Future<List<MobileDevice>> build() {
    return ref.read(loginDevicesRepositoryProvider).list();
  }

  Future<void> revoke(String tokenId) async {
    await ref.read(loginDevicesRepositoryProvider).revoke(tokenId);
    state = AsyncData<List<MobileDevice>>(
      await ref.read(loginDevicesRepositoryProvider).list(),
    );
  }
}

final AsyncNotifierProvider<LoginDevicesController, List<MobileDevice>>
loginDevicesControllerProvider =
    AsyncNotifierProvider<LoginDevicesController, List<MobileDevice>>(
      LoginDevicesController.new,
    );
