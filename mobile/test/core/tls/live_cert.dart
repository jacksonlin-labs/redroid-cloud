import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

class IssuedCertificate {
  IssuedCertificate({
    required this.directory,
    required this.certificatePem,
    required this.privateKeyPem,
  });

  final Directory directory;
  final String certificatePem;
  final String privateKeyPem;

  SecurityContext serverContext() {
    final SecurityContext context = SecurityContext();
    context.useCertificateChainBytes(certificatePem.codeUnits);
    context.usePrivateKeyBytes(privateKeyPem.codeUnits);
    return context;
  }

  Future<void> delete() => directory.delete(recursive: true);
}

Future<IssuedCertificate> issueLoopbackCertificate() async {
  final Directory directory = await Directory.systemTemp.createTemp('rc-tls-');
  final File config = File('${directory.path}/openssl.cnf');
  await config.writeAsString('''
[req]
distinguished_name = dn
x509_extensions = v3
prompt = no
[dn]
CN = 127.0.0.1
[v3]
basicConstraints = critical,CA:true
subjectAltName = IP:127.0.0.1
keyUsage = digitalSignature,keyEncipherment,keyCertSign
extendedKeyUsage = serverAuth
''');
  final ProcessResult result = await Process.run('openssl', <String>[
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-keyout',
    '${directory.path}/key.pem',
    '-out',
    '${directory.path}/cert.pem',
    '-days',
    '1',
    '-nodes',
    '-config',
    config.path,
  ]);
  if (result.exitCode != 0) {
    throw StateError(result.stderr.toString());
  }
  return IssuedCertificate(
    directory: directory,
    certificatePem: await File('${directory.path}/cert.pem').readAsString(),
    privateKeyPem: await File('${directory.path}/key.pem').readAsString(),
  );
}

Future<T> withLiveHttp<T>(Future<T> Function() body) {
  return HttpOverrides.runZoned(
    body,
    createHttpClient: _LiveHttpOverrides().createHttpClient,
  );
}

class _LiveHttpOverrides extends HttpOverrides {}
