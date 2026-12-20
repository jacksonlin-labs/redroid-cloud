import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:redroid_mobile/core/http/profile_http_client.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';

void main() {
  test('rebinds when a profile is saved after the client was built', () async {
    final List<String> opened = <String>[];
    final ProfileHttpClient client = ProfileHttpClient(
      open: (Uri origin) async {
        final String label = '$origin#${ProfileRepository.revision}';
        opened.add(label);
        return MockClient((http.Request request) async {
          return http.Response(label, 200);
        });
      },
    );
    final Uri login = Uri.parse('https://192.168.10.144/api/v1/auth/login');

    expect((await client.get(login)).body, opened.last);
    await client.get(login);
    expect(opened, hasLength(1), reason: 'same origin, nothing saved');

    // Onboarding stores the pinned anchor after the App started.
    ProfileRepository.revision += 1;
    expect((await client.get(login)).body, opened.last);
    expect(opened, hasLength(2));

    await client.get(Uri.parse('https://cloud.example.com/api/v1/me'));
    expect(opened, hasLength(3), reason: 'another server');
    expect(opened.last, startsWith('https://cloud.example.com#'));
  });
}
