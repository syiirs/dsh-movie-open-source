import 'dart:convert';

import 'package:http/http.dart' as http;

class ResourceLink {
  const ResourceLink(this.url, this.note, this.provider);
  final Uri url;
  final String note;
  final String provider;
}

class PanSou {
  PanSou(this.base, {this.token});
  final Uri base;
  final String? token;

  Future<void> test() async {
    final client = http.Client();
    try {
      final request = http.Request('GET', base.resolve('api/health'))
        ..followRedirects = false;
      final response = await client
          .send(request)
          .timeout(const Duration(seconds: 12));
      final json = jsonDecode(
        await response.stream.bytesToString().timeout(
          const Duration(seconds: 12),
        ),
      );
      if (response.statusCode != 200 ||
          json is! Map ||
          json['code'] != 0 ||
          json['data'] is! Map ||
          (json['data'] as Map)['status'] != 'ok') {
        throw StateError('PanSou 服务健康检查失败');
      }
    } finally {
      client.close();
    }
  }

  Future<List<ResourceLink>> search(String title) async {
    final client = http.Client();
    try {
      final request = http.Request('POST', base.resolve('api/search'))
        ..followRedirects = false
        ..headers['Content-Type'] = 'application/json'
        ..body = jsonEncode({
          'kw': title,
          'res': 'merge',
          'cloud_types': ['baidu', 'quark'],
        });
      if (token != null && token!.isNotEmpty) {
        request.headers['Authorization'] = 'Bearer $token';
      }
      final response = await client
          .send(request)
          .timeout(const Duration(seconds: 25));
      final body = await response.stream.bytesToString().timeout(
        const Duration(seconds: 25),
      );
      final json = jsonDecode(body);
      if (response.statusCode != 200 ||
          json is! Map ||
          json['code'] != 0 ||
          json['data'] is! Map) {
        throw StateError('PanSou 查询失败（HTTP ${response.statusCode}）');
      }
      final data = (json['data'] as Map)['merged_by_type'];
      if (data is! Map) return [];
      final links = <Uri, ResourceLink>{};
      for (final provider in ['baidu', 'quark']) {
        final matches = data[provider];
        if (matches is! List) continue;
        for (final item in matches.whereType<Map>()) {
          final uri = Uri.tryParse(item['url']?.toString() ?? '');
          if (uri == null || uri.scheme != 'https' || uri.userInfo.isNotEmpty) {
            continue;
          }
          if (provider == 'baidu' && uri.host != 'pan.baidu.com') continue;
          if (provider == 'quark' && uri.host != 'pan.quark.cn') continue;
          links[uri] = ResourceLink(
            uri,
            item['note']?.toString() ?? '',
            provider,
          );
        }
      }
      return links.values.take(100).toList();
    } finally {
      client.close();
    }
  }
}
