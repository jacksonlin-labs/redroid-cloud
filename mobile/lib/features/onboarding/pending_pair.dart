import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/server/pair_uri.dart';

class PendingPair extends Notifier<PairUri?> {
  @override
  PairUri? build() => null;

  void remember(PairUri value) {
    final PairUri? current = state;
    if (current != null &&
        current.code == value.code &&
        current.origin == value.origin) {
      return;
    }
    state = value;
  }

  void clear() => state = null;
}

final NotifierProvider<PendingPair, PairUri?> pendingPairProvider =
    NotifierProvider<PendingPair, PairUri?>(PendingPair.new);
