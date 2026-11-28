import 'dart:ffi';
import 'dart:io';

import 'package:ffi/ffi.dart';
import 'package:win32/win32.dart';

void useWindowsNetworkSettings() {
  if (Platform.isWindows) HttpOverrides.global = _WindowsNetwork();
}

class _WindowsNetwork extends HttpOverrides {
  static const _key =
      r'Software\Microsoft\Windows\CurrentVersion\Internet Settings';
  final _environment = Platform.environment;

  @override
  HttpClient createHttpClient(SecurityContext? context) {
    final client = super.createHttpClient(context);
    client.connectionTimeout = const Duration(seconds: 12);
    client.findProxy = (uri) {
      if (uri.host == 'localhost' ||
          uri.host == '::1' ||
          uri.host.startsWith('127.')) {
        return 'DIRECT';
      }
      if (_environment.containsKey('HTTPS_PROXY') ||
          _environment.containsKey('https_proxy') ||
          _environment.containsKey('HTTP_PROXY') ||
          _environment.containsKey('http_proxy')) {
        return HttpClient.findProxyFromEnvironment(
          uri,
          environment: _environment,
        );
      }
      final setting = _settings();
      if (setting == null || _bypassed(uri.host, setting.bypass)) {
        return 'DIRECT';
      }
      return windowsProxyRule(uri, setting.server);
    };
    return client;
  }

  ({String server, String bypass})? _settings() => using((arena) {
    final subKey = PCWSTR(_key.toNativeUtf16(allocator: arena).cast());
    PCWSTR arg(String text) =>
        PCWSTR(text.toNativeUtf16(allocator: arena).cast());
    final status = arena<Uint32>();
    final bytes = arena<Uint32>()..value = 4;
    if (RegGetValue(
              HKEY_CURRENT_USER,
              subKey,
              arg('ProxyEnable'),
              RRF_RT_REG_DWORD,
              null,
              status,
              bytes,
            ) !=
            ERROR_SUCCESS ||
        status.value != 1) {
      return null;
    }
    String read(String name) {
      final data = arena<Uint16>(2048);
      bytes.value = 4096;
      final status = RegGetValue(
        HKEY_CURRENT_USER,
        subKey,
        arg(name),
        RRF_RT_REG_SZ,
        null,
        data,
        bytes,
      );
      return status == ERROR_SUCCESS ? data.cast<Utf16>().toDartString() : '';
    }

    return (server: read('ProxyServer'), bypass: read('ProxyOverride'));
  });
}

String windowsProxyRule(Uri uri, String configuration) {
  final entries = configuration
      .split(';')
      .map((entry) => entry.trim())
      .where((entry) => entry.isNotEmpty);
  String? value;
  for (final entry in entries) {
    final pair = entry.split('=');
    if (pair.length == 1 && value == null) value = entry;
    if (pair.length == 2 && pair.first.toLowerCase() == uri.scheme) {
      value = pair.last;
    }
  }
  if (value == null) return 'DIRECT';
  final endpoint = Uri.tryParse(
    value.contains('://') ? value : 'http://$value',
  );
  if (endpoint == null ||
      endpoint.host.isEmpty ||
      endpoint.userInfo.isNotEmpty ||
      endpoint.scheme != 'http' ||
      endpoint.path.isNotEmpty) {
    return 'DIRECT';
  }
  return 'PROXY ${endpoint.authority}; DIRECT';
}

bool _bypassed(String host, String rules) {
  for (final raw
      in rules
          .split(';')
          .map((rule) => rule.trim())
          .where((rule) => rule.isNotEmpty)) {
    if (raw == '<local>' && !host.contains('.')) return true;
    final escaped = raw.split('*').map(RegExp.escape).join('.*');
    if (RegExp('^$escaped\$', caseSensitive: false).hasMatch(host)) return true;
  }
  return false;
}
