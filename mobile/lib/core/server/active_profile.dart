import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';

class ActiveProfileId extends Notifier<String?> {
  @override
  String? build() => null;

  void select(String? id) {
    if (state == id) return;
    state = id;
  }
}

final NotifierProvider<ActiveProfileId, String?> activeProfileIdProvider =
    NotifierProvider<ActiveProfileId, String?>(ActiveProfileId.new);

/// The stored active server, read fresh each time a page that shows it opens.
final FutureProvider<ServerProfile?> activeServerProfileProvider =
    FutureProvider.autoDispose<ServerProfile?>((Ref ref) {
      ref.watch(activeProfileIdProvider);
      return ProfileRepository(ref.read(secureStoreProvider)).active();
    });
