import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/inbox/inbox_model.dart';

class InboxRepository {
  InboxRepository({required this.client});

  final SessionClient client;

  Future<List<InboxItem>> list({DateTime? since}) async {
    final String query = since == null
        ? ''
        : '?since=${Uri.encodeQueryComponent(since.toUtc().toIso8601String())}';
    final response = await client.send(
      method: 'GET',
      path: '/api/v1/mobile/inbox$query',
    );
    if (response.statusCode != 200) return const <InboxItem>[];
    return parseInbox(jsonMap(decodeJson(response.body)));
  }
}

final Provider<InboxRepository> inboxRepositoryProvider =
    Provider<InboxRepository>(
      (Ref ref) => InboxRepository(client: ref.watch(sessionClientProvider)),
    );

final NotifierProvider<InboxBadgeController, int> inboxBadgeProvider =
    NotifierProvider<InboxBadgeController, int>(InboxBadgeController.new);

class InboxBadgeController extends Notifier<int> {
  @override
  int build() => 0;

  void setCount(int count) {
    state = count;
  }
}
