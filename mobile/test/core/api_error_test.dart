import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  test('maps the 02 §6 codes onto the fixed copy', () {
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'AUTH_INVALID_CREDENTIALS',
      ),
      '账号或密码错误',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'INVALID_CREDENTIALS',
      ),
      '账号或密码错误',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'AUTH_PASSWORD_CHANGE_REQUIRED',
      ),
      '需要先在网页控制台修改密码',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'MOBILE_NOT_PERMITTED',
      ),
      '你的账号没有远程控制权限',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'CONTROL_SESSION_ACTIVE',
        details: <String, Object?>{'user': 'alice'},
      ),
      '设备正被 alice 使用',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'AUTOMATION_JOB_ACTIVE',
      ),
      '设备正在执行自动化任务，请稍后再试',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'CAPABILITY_UNSUPPORTED',
      ),
      '这台设备暂不支持手机端控制',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'STREAM_CAPACITY_EXHAUSTED',
      ),
      '当前连接数已满，请稍后再试',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'STREAM_START_TIMEOUT',
      ),
      '画面启动超时，请重试',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'DEVICE_UNAVAILABLE',
      ),
      '设备未运行或已离线',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'CONTROL_SESSION_RELEASED',
      ),
      '控制已释放',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'CONTROL_SESSION_REVOKED',
      ),
      '控制已被管理员收回',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'TRUST_FINGERPRINT_MISMATCH',
      ),
      '证书指纹不一致，已停止连接。请确认二维码来自你的平台',
    );
    expect(
      messageForApiCode(
        lookupAppLocalizations(const Locale('zh')),
        'SOMETHING_ELSE',
      ),
      '出错了（SOMETHING_ELSE），请重试',
    );
    expect(
      messageForApiCode(lookupAppLocalizations(const Locale('zh')), null),
      '出错了（UNKNOWN），请重试',
    );
  });

  test('maps transport failures without reading a response body', () {
    expect(
      messageForTransportError(
        lookupAppLocalizations(const Locale('zh')),
        const SocketException('down'),
      ),
      '连不上平台，请确认手机和平台在同一网络',
    );
    expect(
      messageForTransportError(
        lookupAppLocalizations(const Locale('zh')),
        http.ClientException('down'),
      ),
      '连不上平台，请确认手机和平台在同一网络',
    );
    expect(
      messageForTransportError(
        lookupAppLocalizations(const Locale('zh')),
        const HandshakeException('untrusted'),
      ),
      '平台证书不受信任，请使用内测包重新安装',
    );
    expect(
      messageForTransportError(
        lookupAppLocalizations(const Locale('zh')),
        const TlsException('handshake'),
      ),
      '平台证书不受信任，请使用内测包重新安装',
    );
    expect(
      messageForTransportError(
        lookupAppLocalizations(const Locale('zh')),
        const CertificateException('anchor'),
      ),
      '平台证书不受信任，请使用内测包重新安装',
    );
  });
}
