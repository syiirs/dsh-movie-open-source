import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import 'library/catalog.dart';
import 'library/cloud.dart';
import 'library/database.dart';
import 'library/media.dart';
import 'library/share_gateway.dart';
import 'library/tmdb.dart';
import 'library/transfers.dart';
import 'playback/mpv.dart';
import 'runtime/components.dart';
import 'runtime/releases.dart';
import 'runtime/secret_store.dart';

enum LibraryPage {
  drive('网盘片库'),
  catalog('全网资源'),
  recent('最近添加'),
  history('播放历史'),
  settings('设置');

  const LibraryPage(this.label);
  final String label;
}

class AppController extends ChangeNotifier {
  AppController({
    required this.database,
    required this.catalogSync,
    required this.openList,
    required this.player,
    required this.releases,
    required this.data,
    required this.secrets,
    required this.components,
    required this.profileLock,
  });

  final LibraryDatabase database;
  final CatalogSync catalogSync;
  final ManagedOpenList openList;
  final MpvPlayer player;
  final Releases releases;
  final Directory data;
  final SecretStore secrets;
  final Components components;
  final RandomAccessFile profileLock;
  LibraryPage page = LibraryPage.drive;
  String query = '';
  MediaKind? catalogKind;
  bool catalogBusy = false;
  bool loadingMoreCatalog = false;
  bool catalogHasMore = true;
  bool libraryBusy = false;
  bool listStarting = false;
  String? listError;
  final playback = <String, bool>{
    'resume': true,
    'subtitles': true,
    'danmaku': true,
    'rife': false,
  };
  int catalogCount = 0;
  int _queryId = 0;
  List<MediaTitle> titles = [];
  List<CloudFile> files = [];
  Map<(CloudProvider, String), MediaTitle> matches = {};
  int _matchRevision = 0;
  Map<(CloudProvider, String), MediaTitle> bindings = {};
  final _enriched = <String, MediaTitle>{};
  final _checkedMetadata = <String>{};
  bool tmdbConfigured = false;
  bool _disposed = false;
  List<HistoryEntry> history = [];
  final folders = <CloudProvider, String>{};
  final errors = <CloudProvider, String>{};
  final _busyDrives = <CloudProvider>{};
  String? catalogError;

  static Future<AppController> create() async {
    final storage = await getApplicationSupportDirectory();
    final data = Directory(
      Platform.environment['DSH_DATA_DIR'] ?? p.join(storage.path, 'DSH 影视'),
    );
    await data.create(recursive: true);
    final lock = await File(p.join(data.path, 'client.lock'))
        .open(mode: FileMode.append);
    try {
      await lock.lock(FileLock.exclusive);
    } on FileSystemException {
      await lock.close();
      throw StateError('此片库已由另一个客户端窗口打开');
    }
    try {
      return await _openProfile(data, lock);
    } on Object {
      await lock.close();
      rethrow;
    }
  }

  static Future<AppController> _openProfile(
    Directory data,
    RandomAccessFile lock,
  ) async {
    final database = LibraryDatabase.open(data);
    final key = await rootBundle.loadString('assets/catalog-public.pem');
    final components = Components(
      Directory(p.join(data.path, 'components')),
      key,
    );
    final secrets = SecretStore(Directory(p.join(data.path, 'credentials')));
    final app = AppController(
      database: database,
      catalogSync: CatalogSync(database: database, publicKey: key),
      openList: ManagedOpenList(
        Directory(p.join(data.path, 'openlist')),
        executable: () => components.executable('openlist'),
        secrets: secrets,
      ),
      player: MpvPlayer(() => components.executable('mpv'), database),
      releases: Releases(key),
      data: data,
      secrets: secrets,
      components: components,
      profileLock: lock,
    );
    for (final provider in CloudProvider.values) {
      final folder = await database.preference('directory.${provider.name}');
      if (folder != null) app.folders[provider] = folder;
    }
    app.files = await database.cloudFiles();
    await app._matchCloudFiles();
    app.bindings = await database.manualCloudMatches();
    app.history = await database.watchHistory();
    app.catalogCount = await database.catalogCount();
    app.tmdbConfigured = await secrets.read(key: 'tmdb_key') != null;
    for (final key in app.playback.keys.toList()) {
      final stored = await database.preference('playback.$key');
      if (stored != null) app.playback[key] = stored == 'yes';
    }
    app.titles = await database.catalog();
    app.catalogHasMore = app.titles.length == 80;
    return app;
  }

  void changePage(LibraryPage next) {
    page = next;
    notifyListeners();
    if (next == LibraryPage.catalog && catalogCount == 0) {
      unawaited(refreshCatalog());
    }
    if (next == LibraryPage.history) unawaited(_reloadHistory());
  }

  Future<void> _reloadHistory() async {
    history = await database.watchHistory();
    notifyListeners();
  }

  Future<void> search(String text) async {
    query = text;
    notifyListeners();
    final version = ++_queryId;
    final found = await database.catalog(search: text, kind: catalogKind);
    if (version == _queryId) {
      titles = found;
      catalogHasMore = found.length == 80;
      notifyListeners();
    }
  }

  Future<void> loadMoreCatalog() async {
    if (loadingMoreCatalog || !catalogHasMore || catalogBusy) return;
    loadingMoreCatalog = true;
    final version = _queryId;
    final queryText = query;
    try {
      final next = await database.catalog(
        search: queryText,
        offset: titles.length,
        kind: catalogKind,
      );
      if (version == _queryId) {
        titles = [...titles, ...next];
        catalogHasMore = next.length == 80;
      }
    } finally {
      loadingMoreCatalog = false;
      notifyListeners();
    }
  }

  Future<void> filterCatalog(MediaKind? kind) async {
    catalogKind = kind;
    await search(query);
  }

  Future<void> refreshCatalog() async {
    if (catalogBusy) return;
    catalogBusy = true;
    catalogError = null;
    notifyListeners();
    try {
      catalogCount = await catalogSync.refresh();
      await _matchCloudFiles();
      bindings = await database.manualCloudMatches();
      await search(query);
    } on Object catch (error) {
      catalogError = error.toString();
    } finally {
      catalogBusy = false;
      notifyListeners();
    }
  }

  Future<OpenListApi> _list() async {
    if (openList.running) return openList.start();
    listStarting = true;
    listError = null;
    notifyListeners();
    try {
      return await openList.start();
    } on Object catch (error) {
      listError = error.toString();
      rethrow;
    } finally {
      listStarting = false;
      notifyListeners();
    }
  }

  Future<Map<String, Object?>> cloudSettings(CloudProvider provider) async =>
      (await _list()).settings(provider);

  Future<void> refreshPage() async {
    switch (page) {
      case LibraryPage.catalog:
        await refreshCatalog();
      case LibraryPage.drive || LibraryPage.recent:
        await Future.wait(
          folders.keys.toList().map(
            (provider) => _sync(provider, folders[provider]!),
          ),
        );
      case LibraryPage.history:
        await _reloadHistory();
      case LibraryPage.settings:
        notifyListeners();
    }
  }

  Future<void> _sync(CloudProvider provider, String folder) async {
    try {
      await _driveOperation(provider, () async {
        final api = await _list();
        final next = await api.scan(provider, folder);
        await database.replaceDrive(provider, next);
      });
    } on Object {
      // The provider status keeps the error and the cached library stays visible.
    }
  }

  Future<void> _driveOperation(
    CloudProvider provider,
    Future<void> Function() action,
  ) async {
    if (!_busyDrives.add(provider)) throw StateError('该网盘正在同步，请稍候');
    errors.remove(provider);
    libraryBusy = true;
    notifyListeners();
    try {
      await action();
      files = await database.cloudFiles();
      await _matchCloudFiles();
    } on Object catch (error) {
      errors[provider] = error.toString();
      rethrow;
    } finally {
      _busyDrives.remove(provider);
      libraryBusy = _busyDrives.isNotEmpty;
      notifyListeners();
    }
  }

  Future<void> saveCloud(
    CloudProvider provider,
    String folder,
    Map<String, Object?> changes,
  ) => _driveOperation(provider, () async {
    final api = await _list();
    await api.save(provider, folder, changes);
    await database.setPreference('directory.${provider.name}', folder);
    folders[provider] = folder;
    final next = await api.scan(provider, folder);
    await database.replaceDrive(provider, next);
  });

  Future<void> setPlayback(String key, bool value) async {
    if (!playback.containsKey(key)) throw ArgumentError.value(key);
    await database.setPreference('playback.$key', value ? 'yes' : 'no');
    playback[key] = value;
    notifyListeners();
  }

  Future<bool> partRife(String scope) async {
    final value = await database.preference('rife.$scope');
    return value == null ? playback['rife']! : value == 'yes';
  }

  Future<void> setPartRife(String scope, bool enabled) =>
      database.setPreference('rife.$scope', enabled ? 'yes' : 'no');

  Future<void> play(List<CloudFile> files, int index, {bool? rife}) async {
    final enable =
        (rife ?? playback['rife']!) &&
        !files.any(
          (file) =>
              RegExp(r'2160p|4k|uhd', caseSensitive: false).hasMatch(file.name),
        );
    String? filterDirectory;
    Map<String, String>? environment;
    if (enable) {
      final python = p.dirname(await components.executable('rife'));
      final packages = p.join(python, 'Lib', 'site-packages');
      final vapoursynth = p.join(packages, 'vapoursynth');
      final filter = Directory(p.join(data.path, 'filters'));
      await filter.create(recursive: true);
      final script = await rootBundle.loadString('assets/filters/rife.vpy');
      await File(p.join(filter.path, 'rife.vpy')).writeAsString(script);
      filterDirectory = filter.path;
      environment = {
        'PYTHONPATH': packages,
        'VSSCRIPT_PATH': p.join(vapoursynth, 'vsscript.dll'),
        'PATH': '$vapoursynth;$python;${Platform.environment['PATH'] ?? ''}',
      };
    }
    await player.play(
      await _list(),
      files,
      index,
      resume: playback['resume']!,
      subtitles: playback['subtitles']!,
      danmaku: playback['danmaku']!,
      filterDirectory: filterDirectory,
      environment: environment,
    );
  }

  MediaTitle present(MediaTitle title) => _enriched[title.id] ?? title;

  Future<void> _matchCloudFiles() async {
    final revision = ++_matchRevision;
    final next = await database.inferredCloudMatches(files);
    if (revision == _matchRevision) matches = next;
  }

  MediaTitle? match(CloudFile file) {
    final key = (file.provider, file.group);
    final item = bindings[key] ?? matches[key];
    return item == null ? null : present(item);
  }

  Future<void> setTmdb(String value) async {
    final cleared = value.trim();
    if (cleared.isEmpty ||
        cleared.length > 4096 ||
        cleared.contains(RegExp(r'\s'))) {
      throw const FormatException('请输入 TMDB API 密钥或读取令牌');
    }
    final tmdb = Tmdb(cleared);
    try {
      await tmdb.test();
      await secrets.write(key: 'tmdb_key', value: cleared);
      tmdbConfigured = true;
      _checkedMetadata.clear();
      _enriched.clear();
      notifyListeners();
    } finally {
      tmdb.close();
    }
  }

  Future<void> enrich(MediaTitle title) async {
    if (!tmdbConfigured || !_checkedMetadata.add(title.id)) return;
    final key = await secrets.read(key: 'tmdb_key');
    if (key == null) return;
    final tmdb = Tmdb(key);
    try {
      final resolved = await tmdb.detail(title);
      if (resolved != null) {
        _enriched[title.id] = resolved;
        notifyListeners();
      }
    } on Object {
      _checkedMetadata.remove(title.id);
    } finally {
      tmdb.close();
    }
  }

  Future<void> bind(List<CloudFile> files, MediaTitle title) async {
    await database.bindCloudRecords(files, title.id);
    bindings = await database.manualCloudMatches();
    notifyListeners();
  }

  Future<String?> probeFileTitle(CloudFile file) async {
    final api = await _list();
    final uri = await api.signedPlayback(file.path, await api.token());
    final program = await components.executable('ffprobe');
    final process = await Process.start(program, [
      '-v',
      'error',
      '-probesize',
      '524288',
      '-analyzeduration',
      '1000000',
      '-rw_timeout',
      '6000000',
      '-show_entries',
      'format_tags=title',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      uri.toString(),
    ]);
    final stdout = systemEncoding.decoder.bind(process.stdout).join();
    final stderr = process.stderr.drain<void>();
    try {
      final code = await process.exitCode.timeout(const Duration(seconds: 12));
      await stderr;
      return code == 0 ? validEmbeddedTitle(await stdout) : null;
    } finally {
      process.kill();
    }
  }

  Future<Map<String, Object?>> exportSettings({
    required bool includeAuthorization,
  }) async {
    final api = includeAuthorization && folders.isNotEmpty
        ? await _list()
        : null;
    final drives = <String, Object?>{};
    for (final entry in folders.entries) {
      drives[entry.key.name] = {
        'folder': entry.value,
        if (api != null) 'parameters': await api.exportParameters(entry.key),
      };
    }
    final secret = includeAuthorization
        ? await secrets.read(key: 'baidu_share_cookie')
        : null;
    return {
      'pansou': await database.preference('pansou.url'),
      'drives': drives,
      'playback': playback,
      'baiduShareCookie': ?secret,
    };
  }

  Future<List<String>> importSettings(
    Map<String, Object?> settings, {
    required bool hasAuthorization,
  }) async {
    final errors = <String>[];
    final source = settings['pansou'];
    if (source is String && source.isNotEmpty) {
      final uri = Uri.tryParse(source);
      if (uri == null ||
          !{'http', 'https'}.contains(uri.scheme) ||
          uri.host.isEmpty ||
          uri.userInfo.isNotEmpty ||
          uri.hasQuery ||
          uri.hasFragment) {
        throw const FormatException('导入的 PanSou 地址无效');
      }
      await database.setPreference('pansou.url', uri.toString());
    }
    final drives = settings['drives'];
    final importedPlayback = settings['playback'];
    if (importedPlayback is Map) {
      for (final key in playback.keys.toList()) {
        final value = importedPlayback[key];
        if (value is bool) await setPlayback(key, value);
      }
    }
    if (drives is Map) {
      for (final provider in CloudProvider.values) {
        final value = drives[provider.name];
        if (value is! Map || value['folder'] is! String) continue;
        final folder = value['folder'] as String;
        try {
          libraryPath(provider, folder);
          final parameters = value['parameters'];
          if (hasAuthorization && parameters is Map<String, Object?>) {
            await saveCloud(provider, folder, parameters);
          } else {
            await database.setPreference(
              'directoryHint.${provider.name}',
              folder,
            );
          }
        } on Object catch (error) {
          errors.add('${provider.label} · $error');
        }
      }
    }
    final cookie = settings['baiduShareCookie'];
    if (hasAuthorization &&
        cookie is String &&
        cookie.length <= 16384 &&
        !cookie.contains(RegExp(r'[\r\n]'))) {
      await secrets.write(key: 'baidu_share_cookie', value: cookie);
    }
    return errors;
  }

  Future<TransferPreview> prepareTransfer(
    MediaTitle title,
    String source,
    String code, {
    MissingEpisodes? missing,
  }) async {
    final link = ShareInput.parse(source, code);
    final folder = folders[link.provider];
    if (folder == null) throw StateError('请先连接${link.provider.label}并选择影片目录');
    final name = title.title
        .replaceAll(RegExp(r'[<>:"/\\|?*\x00-\x1f]'), ' ')
        .trim();
    final destination = missing == null
        ? folder
        : [
            folder,
            '$name${title.year == null ? '' : ' (${title.year})'} [DSH 补全]',
            'S${missing.season.toString().padLeft(2, '0')}',
          ].join('/');
    final api = await _list();
    final remote = await api.transferSettings(link.provider);
    final cookie = link.provider == CloudProvider.baidu
        ? await secrets.read(key: 'baidu_share_cookie')
        : remote.cookie;
    if (cookie == null || cookie.isEmpty) {
      throw StateError('请在设置中保存${link.provider.label}的转存授权');
    }
    final gateway = ShareGateway(cookie);
    try {
      final preview = await gateway.preview(link, remote.root, destination);
      return TransferPreview(
        title: title,
        input: link,
        directory: folder,
        destination: destination,
        missing: missing,
        gateway: gateway,
        plan: preview,
        database: database,
        api: api,
        checkFiles: () async => database.replaceDrive(
          link.provider,
          await api.scan(link.provider, folder),
        ),
      );
    } on Object {
      gateway.close();
      rethrow;
    }
  }

  Future<bool> finishTransfer(
    TransferPreview preview,
    List<ShareEntry> filesToTransfer, {
    SharePlan? source,
  }) async {
    final provider = preview.input.provider;
    var done = false;
    await _driveOperation(provider, () async {
      if (folders[provider] != preview.directory) {
        throw StateError('影片目录已改，请重新预览');
      }
      done = await preview.commit(filesToTransfer, source: source);
      bindings = await database.manualCloudMatches();
    });
    return done;
  }

  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  void stopComponents() {
    player.close();
    openList.close();
  }

  @override
  void dispose() {
    _disposed = true;
    stopComponents();
    catalogSync.close();
    unawaited(database.close().whenComplete(profileLock.close));
    super.dispose();
  }
}
