// Entry point for `flutter drive`, which (unlike `flutter test`) can run the
// integration tests on a wirelessly paired iPhone:
//
//   flutter drive --driver=test_driver/integration_test.dart \
//     --target=integration_test/smoke_test.dart -d <device id>
import 'package:integration_test/integration_test_driver.dart';

Future<void> main() => integrationDriver();
