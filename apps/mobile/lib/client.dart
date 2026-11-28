import 'dart:convert';
import 'dart:io';

class CompanionException implements Exception {
  const CompanionException(this.message, [this.status]);
  final String message;
  final int? status;
  @override
  String toString() => message;
}

class CompanionClient {
  CompanionClient(this.base, this.token);
  final Uri base;
  final String token;

  static Uri parseAddress(String value) {
    final text = value.trim();
    final uri = Uri.tryParse(text.contains('://') ? text : 'http://$text');
    final ip = uri == null ? null : InternetAddress.tryParse(uri.host);
    final bytes = ip?.rawAddress;
    final private =
        ip?.type == InternetAddressType.IPv4 &&
        bytes != null &&
        (bytes[0] == 10 ||
            (bytes[0] == 192 && bytes[1] == 168) ||
            (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31));
    if (!private ||
        uri == null ||
        !uri.hasPort ||
        uri.scheme != 'http' ||
        uri.userInfo.isNotEmpty ||
        uri.hasQuery ||
        uri.hasFragment ||
        (uri.path.isNotEmpty && uri.path != '/')) {
      throw const CompanionException('请输入电脑设置页显示的局域网地址和端口');
    }
    return Uri(scheme: uri.scheme, host: uri.host, port: uri.port);
  }

  Uri location(String segment) => base.resolve(segment);
  Map<String, String> get headers => {'Authorization': 'Bearer $token'};

  static Future<CompanionClient> pair(String address, String code) async {
    if (!RegExp(r'^\d{6}$').hasMatch(code.trim())) {
      throw const CompanionException('请输入电脑上的六位配对码');
    }
    final base = parseAddress(address);
    final result = await CompanionClient(base, '').post('/pair', {
      'code': code.trim(),
      'name': Platform.isIOS ? 'iPhone' : 'Android 手机',
    });
    final token = result['token'];
    if (token is! String || !RegExp(r'^[a-f0-9]{64}$').hasMatch(token)) {
      throw const CompanionException('电脑返回了无效的配对信息');
    }
    return CompanionClient(base, token);
  }

  Future<Map<String, dynamic>> get(String route) => _send(route);
  Future<Map<String, dynamic>> post(String route, Map<String, dynamic> data) =>
      _send(route, data: data);

  Future<Map<String, dynamic>> _send(
    String route, {
    Map<String, dynamic>? data,
  }) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 6);
    try {
      final url = location(route);
      final request = await (data == null
          ? client.getUrl(url)
          : client.postUrl(url));
      request.followRedirects = false;
      if (token.isNotEmpty) {
        request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      }
      if (data != null) {
        request.headers.contentType = ContentType.json;
        request.write(jsonEncode(data));
      }
      final response = await request.close().timeout(
        Duration(seconds: route == '/player/play' ? 65 : 15),
      );
      final payload = await utf8.decoder
          .bind(response)
          .join()
          .timeout(const Duration(seconds: 15));
      final result = jsonDecode(payload) as Map<String, dynamic>;
      if (response.statusCode >= 300) {
        throw CompanionException(
          result['error']?.toString() ?? '请求失败',
          response.statusCode,
        );
      }
      return result;
    } on CompanionException {
      rethrow;
    } catch (_) {
      throw const CompanionException('无法连接电脑，请检查局域网和客户端是否开启');
    } finally {
      client.close(force: true);
    }
  }
}
