import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/core/server/pair_uri.dart';

void main() {
  const String hash =
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const String code = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';

  test('parses a valid pairing link and ignores extra parameters', () {
    final String raw =
        'rcloud://pair?v=1&o=${Uri.encodeComponent('https://192.168.10.144/')}&s=$hash&a=&c=$code&n=${Uri.encodeComponent('Acme Cloud')}&extra=1';
    final PairParse parsed = parsePairUri(raw);
    expect(parsed, isA<PairUri>());
    final PairUri link = parsed as PairUri;
    expect(link.origin.toString(), 'https://192.168.10.144');
    expect(link.serverSha256, hash);
    expect(link.anchorSha256, isNull);
    expect(link.code, code);
    expect(link.productName, 'Acme Cloud');
    expect(locationForPairLink(Uri.parse(raw)), '/connect-server');
  });

  test('rejects an unsupported version', () {
    final PairParse parsed = parsePairUri(
      'rcloud://pair?v=2&o=${Uri.encodeComponent('https://192.168.10.144')}&s=$hash&c=$code&n=Acme',
    );
    expect(parsed, isA<PairUriUnsupportedVersion>());
    expect(
      locationForPairLink(
        Uri.parse(
          'rcloud://pair?v=2&o=${Uri.encodeComponent('https://192.168.10.144')}&s=$hash&c=$code&n=Acme',
        ),
      ),
      '/welcome',
    );
  });

  test('reports a missing origin, fingerprint, or code', () {
    expect(
      parsePairUri('rcloud://pair?v=1&s=$hash&c=$code&n=Acme'),
      isA<PairUriMalformed>().having(
        (PairUriMalformed error) => error.field,
        'field',
        'o',
      ),
    );
    expect(
      parsePairUri(
        'rcloud://pair?v=1&o=${Uri.encodeComponent('https://192.168.10.144')}&c=$code&n=Acme',
      ),
      isA<PairUriMalformed>().having(
        (PairUriMalformed error) => error.field,
        'field',
        's',
      ),
    );
    expect(
      parsePairUri(
        'rcloud://pair?v=1&o=${Uri.encodeComponent('https://192.168.10.144')}&s=$hash&n=Acme',
      ),
      isA<PairUriMalformed>().having(
        (PairUriMalformed error) => error.field,
        'field',
        'c',
      ),
    );
  });

  test('rejects an origin that is not https', () {
    final PairParse parsed = parsePairUri(
      'rcloud://pair?v=1&o=${Uri.encodeComponent('http://example.test')}&s=$hash&c=$code&n=Acme',
    );
    expect(
      parsed,
      isA<PairUriMalformed>().having(
        (PairUriMalformed error) => error.field,
        'field',
        'o',
      ),
    );
  });
}
