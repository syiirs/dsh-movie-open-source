import 'dart:convert';
import 'dart:io';

import 'cloud.dart';

class ShareInput {
  const ShareInput(this.url, this.provider, this.code);
  final Uri url;
  final CloudProvider provider;
  final String code;

  static ShareInput parse(String input, String passcode) {
    final raw = RegExp(r'https://[^\s，。]+').firstMatch(input)?.group(0);
    final uri = raw == null ? null : Uri.tryParse(raw);
    if (uri == null ||
        uri.userInfo.isNotEmpty ||
        uri.hasPort ||
        uri.pathSegments.length != 2 ||
        uri.pathSegments.first != 's' ||
        !RegExp(r'^[A-Za-z0-9_-]+$').hasMatch(uri.pathSegments.last)) {
      throw const FormatException('请输入完整的百度或夸克分享链接');
    }
    final provider = switch (uri.host) {
      'pan.baidu.com' => CloudProvider.baidu,
      'pan.quark.cn' => CloudProvider.quark,
      _ => throw const FormatException('链接属于未支持的网盘'),
    };
    final code = passcode.trim().isEmpty
        ? (uri.queryParameters['pwd'] ?? '')
        : passcode.trim();
    if (!RegExp(r'^[A-Za-z0-9]{0,16}$').hasMatch(code)) {
      throw const FormatException('提取码格式无效');
    }
    return ShareInput(uri, provider, code);
  }
}

class ShareEntry {
  const ShareEntry(
    this.name,
    this.id, {
    this.token = '',
    this.path = '',
    this.directory = false,
  });
  final String name;
  final String id;
  final String token;
  final String path;
  final bool directory;
}

class SharePlan {
  const SharePlan(this.files, this.submit, {this.open});
  final List<ShareEntry> files;
  final Future<void> Function(List<ShareEntry> selected) submit;
  final Future<SharePlan> Function(ShareEntry folder)? open;
}

class TransferRejected implements Exception {
  const TransferRejected(this.message);
  final String message;
  @override
  String toString() => message;
}

class ShareGateway {
  ShareGateway(String cookie) {
    for (final field in cookie.split(';')) {
      final at = field.indexOf('=');
      if (at > 0) {
        _cookies[field.substring(0, at).trim()] = field
            .substring(at + 1)
            .trim();
      }
    }
    if (_cookies.isEmpty) throw const FormatException('请先配置转存所需的网盘登录授权');
  }

  final _client = HttpClient()..connectionTimeout = const Duration(seconds: 15);
  final _cookies = <String, String>{};
  static const _agent =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

  Future<({Uri uri, String body})> _response(
    Uri uri, {
    Object? json,
    Map<String, String>? form,
    Uri? referer,
    int redirects = 0,
  }) async {
    final request = await _client.openUrl(
      json != null || form != null ? 'POST' : 'GET',
      uri,
    );
    request.followRedirects = false;
    request.headers.set(HttpHeaders.userAgentHeader, _agent);
    request.headers.set(HttpHeaders.acceptEncodingHeader, 'identity');
    request.headers.set(
      'Cookie',
      _cookies.entries.map((entry) => '${entry.key}=${entry.value}').join('; '),
    );
    if (referer != null) request.headers.set('Referer', referer.toString());
    if (json != null) {
      request.headers.contentType = ContentType.json;
      request.write(jsonEncode(json));
    }
    if (form != null) {
      request.headers.contentType = ContentType(
        'application',
        'x-www-form-urlencoded',
        charset: 'UTF-8',
      );
      request.write(Uri(queryParameters: form).query);
    }
    final response = await request.close().timeout(const Duration(seconds: 30));
    for (final cookie in response.cookies) {
      _cookies[cookie.name] = cookie.value;
    }
    final location = response.headers.value(HttpHeaders.locationHeader);
    if (response.isRedirect &&
        location != null &&
        redirects < 3 &&
        json == null &&
        form == null) {
      final redirected = uri.resolve(location);
      await response.drain<void>();
      if (redirected.scheme != 'https' || redirected.host != uri.host) {
        throw const FormatException('分享链接需要重新登录或已失效');
      }
      return _response(redirected, referer: referer, redirects: redirects + 1);
    }
    final bytes = await response
        .timeout(const Duration(seconds: 30))
        .fold<List<int>>([], (buffer, block) {
          if (buffer.length + block.length > 4 * 1024 * 1024) {
            throw const FormatException('分享页返回的数据过大');
          }
          return buffer..addAll(block);
        });
    return (uri: uri, body: utf8.decode(bytes, allowMalformed: true));
  }

  Future<SharePlan> preview(ShareInput input, String root, String folder) =>
      input.provider == CloudProvider.baidu
      ? _baidu(input, root, folder)
      : _quark(input, root, folder);

  Future<SharePlan> _baidu(ShareInput input, String root, String folder) async {
    const host = 'pan.baidu.com';
    Uri api(String path, Map<String, String> query) => Uri.https(host, path, {
      'channel': 'chunlei',
      'web': '1',
      'app_id': '250528',
      'clienttype': '0',
      ...query,
    });
    final first = await _response(Uri.https(host, input.url.path));
    final code =
        first.uri.queryParameters['surl'] ??
        input.url.pathSegments.last.replaceFirst(RegExp(r'^1(?=.)'), '');
    final info = RegExp(
      r'<script[^>]+id="locals-data"[^>]*>([\s\S]*?)</script>',
    ).firstMatch(first.body);
    if (info == null) throw const FormatException('百度分享页无法读取，请检查链接和登录');
    final detail = jsonDecode(info.group(1)!) as Map;
    final share = detail['shareid']?.toString() ?? '';
    final owner = detail['share_uk']?.toString() ?? '';
    final access = detail['bdstoken']?.toString() ?? '';
    if (share.isEmpty || owner.isEmpty || access.isEmpty) {
      throw const FormatException('百度分享页缺少转存所需信息');
    }
    var key = '';
    if (input.code.isNotEmpty || first.uri.path == '/share/init') {
      final verify = await _response(
        api('/share/verify', {'surl': code}),
        referer: first.uri,
        form: {'pwd': input.code},
      );
      final result = _readBaidu(verify.body, '验证提取码');
      final raw = result['randsk']?.toString() ?? '';
      if (raw.isNotEmpty) key = Uri.decodeComponent(raw);
    }
    final targetPath =
        '/${[root, folder].join('/').split('/').where((part) => part.isNotEmpty).join('/')}';
    Future<void> submit(List<ShareEntry> selected) async {
      final result = await _response(
        api('/share/transfer', {
          'shareid': share,
          'from': owner,
          'bdstoken': access,
          if (key.isNotEmpty) 'sekey': key,
        }),
        referer: first.uri,
        form: {
          'path': targetPath,
          'fsidlist': jsonEncode(selected.map((entry) => entry.id).toList()),
        },
      );
      final payload = jsonDecode(result.body);
      if (payload is Map && payload['errno'] is int && payload['errno'] != 0) {
        throw TransferRejected('百度转存失败（errno ${payload['errno']}）');
      }
      _readBaidu(result.body, '转存');
    }

    Future<SharePlan> list(String path, {String? remotePath}) async {
      final listed = await _response(
        api('/share/list', {
          'uk': owner,
          'shareid': share,
          'shorturl': code,
          'dir': remotePath ?? '/',
          'root': remotePath == null ? '1' : '0',
          'page': '1',
          'num': '100',
          'showempty': '0',
        }),
        referer: first.uri,
      );
      final rows = _readBaidu(listed.body, '列出分享文件')['list'];
      final entries = _entries(rows, 'server_filename', 'fs_id', parent: path);
      final remotePaths = {
        if (rows is List)
          for (final row in rows.whereType<Map>())
            if (row['path'] is String) '${row['fs_id']}': row['path'] as String,
      };
      return SharePlan(
        entries,
        submit,
        open: (folder) {
          final remote = remotePaths[folder.id];
          if (remote == null || !remote.startsWith('/')) {
            throw const FormatException('分享目录没有可读取的路径');
          }
          return list(folder.path, remotePath: remote);
        },
      );
    }

    return list('');
  }

  Map _readBaidu(String body, String action) {
    final data = jsonDecode(body) as Map;
    if (data['errno'] != 0) {
      throw FormatException('百度$action失败（errno ${data['errno']}）');
    }
    return data;
  }

  Future<SharePlan> _quark(ShareInput input, String root, String folder) async {
    final id = input.url.pathSegments.last;
    final token = await _quarkData(
      '/share/sharepage/token',
      json: {'pwd_id': id, 'passcode': input.code},
    );
    final stoken = token['stoken'];
    if (stoken is! String || stoken.isEmpty) {
      throw const FormatException('夸克分享授权失败');
    }
    Future<String> findTarget() async {
      var target = root.isEmpty ? '0' : root;
      for (final part in folder.split('/').where((part) => part.isNotEmpty)) {
        String? found;
        for (var page = 1; page <= 20 && found == null; page++) {
          final list = await _quarkData(
            '/file/sort',
            query: {
              'pdir_fid': target,
              '_page': '$page',
              '_size': '100',
              '_fetch_total': '1',
            },
          );
          final rows = (list['list'] as List?) ?? [];
          for (final row in rows.whereType<Map>()) {
            if (row['file_name'] == part &&
                (row['dir'] == true || row['file_type'] == 0)) {
              found = row['fid']?.toString();
              break;
            }
          }
          if (rows.length < 100) break;
        }
        if (found == null || found.isEmpty) {
          throw const TransferRejected('夸克影片目录尚未同步，请稍后重试');
        }
        target = found;
      }
      return target;
    }

    Future<void> submit(String parentId, List<ShareEntry> selected) async {
      final target = await findTarget();
      final result = await _quarkData(
        '/share/sharepage/save',
        canRejectTransfer: true,
        json: {
          'pwd_id': id,
          'stoken': stoken,
          'pdir_fid': parentId,
          'scene': 'link',
          'to_pdir_fid': target,
          'pdir_save_all': false,
          'exclude_fids': [],
          'fid_list': selected.map((entry) => entry.id).toList(),
          'fid_token_list': selected.map((entry) => entry.token).toList(),
        },
      );
      final task = result['task_id'];
      if (task == null) throw const FormatException('夸克未返回转存任务');
      for (var retry = 0; retry < 12; retry++) {
        final state = await _quarkData(
          '/task',
          query: {'task_id': task.toString(), 'retry_index': '$retry'},
        );
        if (state['status'] == 2) return;
        if (state['status'] == 3) throw const TransferRejected('夸克转存任务失败');
        await Future<void>.delayed(const Duration(milliseconds: 650));
      }
    }

    Future<SharePlan> list(String path, String parent) async {
      final shared = await _quarkData(
        '/share/sharepage/detail',
        query: {
          'pwd_id': id,
          'stoken': stoken,
          'pdir_fid': parent,
          '_page': '1',
          '_size': '100',
        },
      );
      return SharePlan(
        _entries(
          shared['list'],
          'file_name',
          'fid',
          parent: path,
          tokenKey: 'share_fid_token',
        ),
        (selected) => submit(parent, selected),
        open: (folder) => list(folder.path, folder.id),
      );
    }

    return list('', '0');
  }

  Future<Map> _quarkData(
    String path, {
    Map<String, String> query = const {},
    Object? json,
    bool canRejectTransfer = false,
  }) async {
    final response = await _response(
      Uri.https('drive-pc.quark.cn', '/1/clouddrive$path', {
        'pr': 'ucpro',
        'fr': 'pc',
        'uc_param_str': '',
        ...query,
      }),
      json: json,
      referer: Uri.https('pan.quark.cn'),
    );
    final result = jsonDecode(response.body) as Map;
    if (canRejectTransfer && result['code'] is int && result['code'] != 0) {
      throw TransferRejected('夸克转存失败（代码 ${result['code']}）');
    }
    if (result['code'] != 0 || result['data'] is! Map) {
      throw FormatException('夸克请求失败（代码 ${result['code']}）');
    }
    return result['data'] as Map;
  }

  List<ShareEntry> _entries(
    Object? rows,
    String nameKey,
    String idKey, {
    required String parent,
    String? tokenKey,
  }) {
    if (rows is! List || rows.isEmpty) throw const FormatException('分享目录为空');
    if (rows.length >= 100) throw const FormatException('分享目录条目较多，请提供更具体的分享链接');
    final entries = <ShareEntry>[];
    for (final row in rows.whereType<Map>()) {
      final name = row[nameKey];
      final id = row[idKey]?.toString();
      final token = tokenKey == null ? '' : row[tokenKey]?.toString();
      if (name is! String ||
          name.isEmpty ||
          name == '.' ||
          name == '..' ||
          name.contains(RegExp(r'[/\\\r\n]')) ||
          id == null ||
          id.isEmpty ||
          token == null ||
          (tokenKey != null && token.isEmpty)) {
        continue;
      }
      entries.add(
        ShareEntry(
          name,
          id,
          token: token,
          path: parent.isEmpty ? name : '$parent/$name',
          directory:
              row['isdir'] == 1 || row['dir'] == true || row['file_type'] == 0,
        ),
      );
    }
    if (entries.isEmpty) throw const FormatException('分享里没有可转存的条目');
    return entries;
  }

  void close() => _client.close(force: true);
}
