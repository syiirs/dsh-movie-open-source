import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';
import 'package:path/path.dart' as p;
import 'package:xml/xml.dart';

import '../runtime/secret_store.dart';

enum CloudProvider {
  baidu('百度网盘', 'BaiduNetdisk'),
  quark('夸克网盘', 'Quark');

  const CloudProvider(this.label, this.driver);
  final String label;
  final String driver;
  String get mount => '/$name';
}

class CloudFile {
  const CloudFile({
    required this.provider,
    required this.path,
    required this.title,
    required this.group,
    this.season,
    this.episode,
    this.added = 0,
  });

  final CloudProvider provider;
  final String path;
  final String title;
  final String group;
  final int? season;
  final int? episode;
  final int added;
  String get name => p.posix.basename(path);
}

String libraryPath(CloudProvider provider, String folder) {
  final pieces = folder
      .replaceAll(r'\', '/')
      .split('/')
      .where((part) => part.isNotEmpty);
  if (pieces.any((part) => part == '..' || part == '.')) {
    throw const FormatException('请选择网盘内的影片目录');
  }
  return [provider.mount, ...pieces].join('/');
}

class OpenListApi {
  OpenListApi(
    this.base,
    this.password, {
    http.Client? client,
    this.username = 'admin',
  }) : client = client ?? http.Client();

  final Uri base;
  final String password;
  final String username;
  final http.Client client;

  Future<String> token() async {
    final result = await _call(
      'POST',
      '/api/auth/login',
      body: {'username': username, 'password': password},
    );
    if (result is Map && result['token'] is String) {
      return result['token'] as String;
    }
    throw const OpenListException('OpenList 登录失败');
  }

  Future<Object?> _call(
    String method,
    String path, {
    String? token,
    Object? body,
  }) async {
    final request = http.Request(method, base.resolve(path))
      ..followRedirects = false;
    if (token != null) request.headers['Authorization'] = token;
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }
    try {
      final response = await client
          .send(request)
          .timeout(const Duration(seconds: 15));
      final raw = await response.stream.bytesToString().timeout(
        const Duration(seconds: 20),
      );
      final json = jsonDecode(raw);
      if (response.statusCode == 200 && json is Map) {
        if (json['code'] == 200) return json['data'];
        final code = json['code'];
        throw OpenListException(
          'OpenList 拒绝操作${code is int ? '（代码 $code）' : ''}',
        );
      }
    } on FormatException {
      throw const OpenListException('OpenList 返回了无效数据');
    } on TimeoutException {
      throw const OpenListException('OpenList 或网盘响应超时');
    }
    throw const OpenListException('OpenList 拒绝操作，请检查授权和目录');
  }

  Future<Map<String, Object?>?> storage(
    CloudProvider provider,
    String auth,
  ) async {
    final data = await _call(
      'GET',
      '/api/admin/storage/list?page=1&per_page=0',
      token: auth,
    );
    if (data is! Map || (data['content'] != null && data['content'] is! List)) {
      throw const OpenListException('无法读取 OpenList 挂载列表');
    }
    final rows = (data['content'] as List?) ?? const [];
    for (final row in rows.whereType<Map>()) {
      if (row['mount_path'] != provider.mount) continue;
      if (row['driver'] != provider.driver || row['id'] is! int) {
        throw const OpenListException('挂载路径已被其他驱动使用');
      }
      final details = await _call(
        'GET',
        '/api/admin/storage/get?id=${row['id']}',
        token: auth,
      );
      if (details is Map &&
          details['id'] == row['id'] &&
          details['mount_path'] == provider.mount &&
          details['driver'] == provider.driver) {
        return Map<String, Object?>.from(details);
      }
      throw const OpenListException('OpenList 挂载在读取时发生变更');
    }
    return null;
  }

  Future<Map<String, Object?>> settings(CloudProvider provider) async {
    final auth = await token();
    final row = await storage(provider, auth);
    if (row == null) return {};
    final extra = jsonDecode(row['addition'] as String? ?? '{}');
    final secret = {
      'refresh_token',
      'client_secret',
      'cookie',
      'access_token',
      'AccessToken',
    };
    return {
      for (final entry in (extra as Map).entries)
        if (!secret.contains(entry.key)) entry.key.toString(): entry.value,
    };
  }

  Future<({String root, String? cookie})> transferSettings(
    CloudProvider provider,
  ) async {
    final auth = await token();
    final row = await storage(provider, auth);
    if (row == null) throw const OpenListException('请先配置要转存的网盘');
    final extra = jsonDecode(row['addition'] as String? ?? '{}') as Map;
    return (
      root:
          (extra[provider == CloudProvider.baidu
                      ? 'root_folder_path'
                      : 'root_folder_id'] ??
                  '')
              .toString(),
      cookie: provider == CloudProvider.quark
          ? extra['cookie'] as String?
          : null,
    );
  }

  Future<Map<String, Object?>> exportParameters(CloudProvider provider) async {
    final auth = await token();
    final row = await storage(provider, auth);
    if (row == null) throw const OpenListException('未找到要导出的网盘挂载');
    return Map<String, Object?>.from(
        jsonDecode(row['addition'] as String? ?? '{}') as Map,
      )
      ..remove('AccessToken')
      ..remove('access_token');
  }

  Future<void> save(
    CloudProvider provider,
    String folder,
    Map<String, Object?> changes,
  ) async {
    final path = libraryPath(provider, folder);
    final auth = await token();
    final previous = await storage(provider, auth);
    final current = Map<String, Object?>.from(
      jsonDecode(previous?['addition'] as String? ?? '{}') as Map,
    );
    final allowed = provider == CloudProvider.baidu
        ? <String, Type>{
            'root_folder_path': String,
            'use_online_api': bool,
            'api_url_address': String,
            'client_id': String,
            'client_secret': String,
            'refresh_token': String,
            'download_api': String,
            'order_by': String,
            'order_direction': String,
            'only_list_video_file': bool,
          }
        : <String, Type>{
            'root_folder_id': String,
            'cookie': String,
            'order_by': String,
            'order_direction': String,
            'use_transcoding_address': bool,
            'only_list_video_file': bool,
          };
    final checked = <String, Object?>{};
    for (final entry in changes.entries) {
      final type = allowed[entry.key];
      if (type == null) continue;
      final value = entry.value;
      if ((type == String && value is! String) ||
          (type == bool && value is! bool) ||
          (value is String &&
              (value.length > 16384 || value.contains(RegExp(r'[\r\n]'))))) {
        throw const OpenListException('网盘参数格式无效');
      }
      if (entry.key == 'api_url_address' &&
          value is String &&
          value.isNotEmpty) {
        final uri = Uri.tryParse(value);
        if (uri == null ||
            uri.scheme != 'https' ||
            uri.host.isEmpty ||
            uri.userInfo.isNotEmpty) {
          throw const OpenListException('令牌接口需要有效的 HTTPS 地址');
        }
      }
      checked[entry.key] = value;
    }
    const identity = {'refresh_token', 'client_id', 'client_secret'};
    if (checked.entries.any(
      (entry) =>
          identity.contains(entry.key) && entry.value != current[entry.key],
    )) {
      current.remove('AccessToken');
      current.remove('access_token');
    }
    final candidate = {
      ...?previous,
      'driver': provider.driver,
      'mount_path': provider.mount,
      if (previous == null) 'webdav_policy': 'native_proxy',
      if (previous == null && provider == CloudProvider.quark)
        'web_proxy': true,
      'addition': jsonEncode({
        if (previous == null && provider == CloudProvider.baidu) ...{
          'root_folder_path': '/',
          'download_api': 'official',
        },
        if (previous == null && provider == CloudProvider.quark)
          'root_folder_id': '0',
        ...current,
        ...checked,
      }),
    };
    try {
      await _call(
        'POST',
        '/api/admin/storage/${previous == null ? 'create' : 'update'}',
        token: auth,
        body: candidate,
      );
      await list(path, auth, refresh: true);
    } catch (_) {
      try {
        if (previous != null) {
          await _call(
            'POST',
            '/api/admin/storage/update',
            token: auth,
            body: previous,
          );
        } else {
          final created = await storage(provider, auth);
          if (created != null) {
            await _call(
              'POST',
              '/api/admin/storage/delete?id=${created['id']}',
              token: auth,
            );
          }
        }
      } catch (_) {
        throw const OpenListException('连接验证失败，OpenList 未确认恢复，请检查该挂载');
      }
      throw const OpenListException('连接验证失败，已恢复原挂载配置');
    }
  }

  Future<List<Map<String, Object?>>> list(
    String path,
    String auth, {
    bool refresh = false,
  }) async {
    final result = <Map<String, Object?>>[];
    for (var page = 1; page <= 1000; page++) {
      final data = await _call(
        'POST',
        '/api/fs/list',
        token: auth,
        body: {
          'path': path,
          'page': page,
          'per_page': 200,
          'refresh': refresh && page == 1,
        },
      );
      if (data is! Map ||
          data['total'] is! int ||
          (data['content'] != null && data['content'] is! List)) {
        throw const OpenListException('OpenList 返回了无效的目录列表');
      }
      final rows = (data['content'] as List?) ?? const [];
      if (rows.any(
        (row) =>
            row is! Map || row['name'] is! String || row['is_dir'] is! bool,
      )) {
        throw const OpenListException('OpenList 返回了无效的文件条目');
      }
      result.addAll(rows.map((row) => Map<String, Object?>.from(row as Map)));
      if (result.length >= (data['total'] as int)) return result;
      if (rows.isEmpty) break;
    }
    throw const OpenListException('网盘目录不完整，请选择更具体的影片目录');
  }

  Future<List<CloudFile>> scan(CloudProvider provider, String folder) async {
    final root = libraryPath(provider, folder);
    final auth = await token();
    final media = <CloudFile>[];
    final video = RegExp(
      r'\.(mkv|mp4|webm|m2ts|avi|mov|ts|wmv|flv|m4v)$',
      caseSensitive: false,
    );
    final storageCategories = RegExp(
      r'^(电影|电视剧|剧集|动漫|动画|综艺|纪录片|电影合集|movies|tv|series|anime)$',
      caseSensitive: false,
    );
    var directories = 0;
    Future<void> visit(
      String dir,
      String? group,
      int depth, [
      String? inheritedTitle,
    ]) async {
      if (++directories > 5000 || depth > 12 || media.length > 50000) {
        throw const OpenListException('影片目录太大，请选择更具体的目录');
      }
      final rows = await list(dir, auth, refresh: true);
      final shortEpisode = RegExp(
        r'^(?:ep?|episode)?[._ -]*([0-9]{1,3})(?:[._ -]|$)',
        caseSensitive: false,
      );
      final seasonFolder = RegExp(
        r'(?:第\s*(\d+)\s*季|\bseason[ ._\-]*(\d+)|\bS(\d+)\b)',
        caseSensitive: false,
      ).firstMatch(dir);
      final hasNumberedSeries =
          rows.where((row) {
            final name = row['name'] as String;
            return row['is_dir'] != true &&
                video.hasMatch(name) &&
                shortEpisode.hasMatch(p.posix.basenameWithoutExtension(name));
          }).length >
          1;
      final nfo = <String, String>{};
      for (final row in rows) {
        final name = row['name'];
        if (row['is_dir'] != true &&
            name is String &&
            name.toLowerCase().endsWith('.nfo') &&
            !name.contains(RegExp(r'[/\\]'))) {
          nfo[name.toLowerCase()] = name;
        }
      }
      var groupTitle = inheritedTitle;
      final groupFile = nfo['tvshow.nfo'] ?? nfo['movie.nfo'];
      if (group != null && groupFile != null && dir == group) {
        groupTitle = await _nfoTitle('$dir/$groupFile', auth);
      }
      for (final row in rows) {
        final name = row['name'] as String;
        if (name.isEmpty ||
            name == '.' ||
            name == '..' ||
            name.contains('/') ||
            name.contains(r'\')) {
          throw const OpenListException('网盘返回了无效的文件路径');
        }
        final path = '$dir/$name';
        if (row['is_dir'] == true) {
          await visit(
            path,
            group ?? (storageCategories.hasMatch(name) ? null : path),
            depth + 1,
            groupTitle,
          );
          continue;
        }
        if (!video.hasMatch(name)) continue;
        final series = RegExp(
          r'(?:\bS(\d{1,2})[ ._\-]*E(\d{1,4})\b)|第\s*(\d{1,4})\s*集',
          caseSensitive: false,
        ).firstMatch(name);
        final season =
            series?.group(1) ??
            seasonFolder?.groups([1, 2, 3]).whereType<String>().firstOrNull;
        final fallback = hasNumberedSeries || seasonFolder != null
            ? shortEpisode
                  .firstMatch(p.posix.basenameWithoutExtension(name))
                  ?.group(1)
            : null;
        final episode = series?.group(2) ?? series?.group(3) ?? fallback;
        final sidecar =
            nfo['${p.posix.basenameWithoutExtension(name).toLowerCase()}.nfo'];
        final filmTitle =
            groupTitle ??
            (group == null && sidecar != null
                ? await _nfoTitle('$dir/$sidecar', auth)
                : null);
        media.add(
          CloudFile(
            provider: provider,
            path: path,
            title:
                filmTitle ??
                (group != null
                    ? p.posix.basename(group)
                    : name.replaceFirst(video, '')),
            group: group ?? path,
            season: season != null ? int.tryParse(season) : null,
            episode: episode != null ? int.tryParse(episode) : null,
          ),
        );
      }
    }

    await visit(root, null, 0);
    return media;
  }

  Uri playbackUrl(String path, [String? sign]) => base.replace(
    pathSegments: ['d', ...path.split('/').where((item) => item.isNotEmpty)],
    queryParameters: sign == null || sign.isEmpty ? null : {'sign': sign},
  );

  Future<Uri> signedPlayback(String path, String auth) async {
    final data = await _call(
      'POST',
      '/api/fs/get',
      token: auth,
      body: {'path': path},
    );
    if (data is! Map) throw const OpenListException('未找到可播放文件');
    return playbackUrl(path, data['sign'] as String?);
  }

  Future<String?> _nfoTitle(String path, String auth) async {
    try {
      final url = await signedPlayback(path, auth);
      final response = await client
          .send(http.Request('GET', url))
          .timeout(const Duration(seconds: 8));
      if (response.statusCode != 200) {
        await response.stream.listen(null).cancel();
        return null;
      }
      final bytes = <int>[];
      await for (final chunk in response.stream.timeout(
        const Duration(seconds: 8),
      )) {
        if (bytes.length + chunk.length > 128 * 1024) return null;
        bytes.addAll(chunk);
      }
      final nfo = XmlDocument.parse(utf8.decode(bytes, allowMalformed: true));
      return validEmbeddedTitle(nfo.rootElement.getElement('title')?.innerText);
    } on Exception {
      return null;
    }
  }

  void close() => client.close();
}

String? validEmbeddedTitle(String? title) {
  final clean = title?.replaceAll(RegExp(r'[\x00-\x1f]'), ' ').trim();
  return clean != null && clean.isNotEmpty && clean.length <= 200
      ? clean
      : null;
}

class OpenListException implements Exception {
  const OpenListException(this.message);
  final String message;
  @override
  String toString() => message;
}

class ManagedOpenList {
  ManagedOpenList(
    this.directory, {
    required this.executable,
    required this.secrets,
  });

  final Directory directory;
  final Future<String> Function() executable;
  final SecretStore secrets;
  Process? _process;
  OpenListApi? _api;
  Future<OpenListApi>? _starting;
  bool _closed = false;

  bool get running => _api != null;
  Future<OpenListApi> start() => _api != null
      ? Future.value(_api!)
      : (_starting ??= _start().whenComplete(() => _starting = null));

  Future<OpenListApi> _start() async {
    if (_closed) throw const OpenListException('客户端正在退出');
    final binary = await executable();
    if (!await File(binary).exists()) {
      throw const OpenListException('当前开发环境没有 OpenList 运行组件');
    }
    await directory.create(recursive: true);
    final file = File(p.join(directory.path, 'config.json'));
    const key = 'managed_openlist_password';
    var password = await secrets.read(key: key);
    if (!await file.exists() || password == null) {
      final rng = Random.secure();
      password = List<int>.generate(
        24,
        (_) => rng.nextInt(256),
      ).map((value) => value.toRadixString(16).padLeft(2, '0')).join();
      final result = await Process.run(
        binary,
        ['admin', 'set', password, '--data', directory.path],
        workingDirectory: directory.path,
        environment: {'OPENLIST_ADMIN_PASSWORD': password},
      );
      if (result.exitCode != 0 || !await file.exists()) {
        throw const OpenListException('OpenList 初始化失败');
      }
      await secrets.write(key: key, value: password);
    }
    final sock = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    final port = sock.port;
    await sock.close();
    final config =
        jsonDecode(await file.readAsString()) as Map<String, Object?>;
    config['scheme'] = {
      ...?(config['scheme'] as Map?),
      'address': '127.0.0.1',
      'http_port': port,
      'https_port': -1,
    };
    final next = File('${file.path}.tmp');
    await next.writeAsString(jsonEncode(config), flush: true);
    await next.rename(file.path);
    if (_closed) throw const OpenListException('客户端正在退出');
    final process = await Process.start(binary, [
      'server',
      '--data',
      directory.path,
    ], workingDirectory: directory.path);
    _process = process;
    unawaited(process.stdout.drain<void>());
    unawaited(process.stderr.drain<void>());
    final transport = HttpClient()
      ..connectionTimeout = const Duration(seconds: 2)
      ..findProxy = (_) => 'DIRECT';
    final api = OpenListApi(
      Uri.parse('http://127.0.0.1:$port'),
      password,
      client: IOClient(transport),
    );
    var exited = false;
    unawaited(
      process.exitCode.then((_) {
        exited = true;
        if (_process == process) {
          _process = null;
          _api = null;
        }
        api.close();
      }),
    );
    Object? lastFailure;
    for (var attempt = 0; attempt < 40 && !exited && !_closed; attempt++) {
      try {
        await api.token();
        if (!exited && !_closed) {
          _api = api;
          return api;
        }
      } on Exception catch (error) {
        lastFailure = error;
        await Future<void>.delayed(const Duration(milliseconds: 250));
      }
    }
    process.kill();
    throw OpenListException(
      'OpenList 未就绪${lastFailure is OpenListException ? ' · $lastFailure' : ''}',
    );
  }

  void close() {
    _closed = true;
    _process?.kill();
    _api?.close();
  }
}
