import 'package:redroid_mobile/features/auth/secure_store.dart';

class ProfilePrefs {
  ProfilePrefs(this.store);

  final SecureStore store;

  static String key(String profileId, String name) => 'pref.$profileId.$name';

  Future<void> write(String profileId, String name, String value) {
    return store.write(key(profileId, name), value);
  }

  Future<String?> read(String profileId, String name) {
    return store.read(key(profileId, name));
  }

  Future<void> deleteAll(String profileId, List<String> names) async {
    for (final String name in names) {
      await store.delete(key(profileId, name));
    }
  }
}
