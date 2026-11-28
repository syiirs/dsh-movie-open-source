import 'dart:async';
import 'dart:convert';
import 'dart:ffi';
import 'dart:io';

import 'package:ffi/ffi.dart';
import 'package:path/path.dart' as p;
import 'package:win32/win32.dart';

import '../library/cloud.dart';
import '../library/database.dart';
import 'sidecars.dart';

String playlistText(Uri base, List<CloudFile> files) => [
  '#EXTM3U',
  for (final (index, file) in files.indexed) ...[
    '#EXTINF:-1,${(file.episode == null ? file.name : '第 ${file.episode} 集 · ${file.name}').replaceAll(RegExp(r'[\r\n]'), ' ')}',
    base.resolve('$index').toString(),
  ],
  '',
].join('\n');

class MpvPlayer {
  MpvPlayer(this.executable, this.database, {this.processOptions = const []});

  final Future<String> Function() executable;
  final LibraryDatabase database;
  final List<String> processOptions;
  Process? _process;
  Future<void>? _opening;

  Future<void> play(
    OpenListApi api,
    List<CloudFile> files,
    int start, {
    bool resume = true,
    bool subtitles = true,
    bool danmaku = true,
    String? filterDirectory,
    Map<String, String>? environment,
  }) async {
    if (_opening != null) throw StateError('正在打开播放器');
    if (files.isEmpty || start < 0 || start >= files.length) {
      throw ArgumentError('无效的播放位置');
    }
    if (!Platform.isWindows) {
      throw StateError('当前开发环境没有可用的 Windows mpv');
    }
    final playing = _play(
      api,
      List.unmodifiable(files),
      start,
      resume: resume,
      subtitles: subtitles,
      danmaku: danmaku,
      filterDirectory: filterDirectory,
      environment: environment,
    );
    _opening = playing;
    try {
      await playing;
    } finally {
      _opening = null;
    }
  }

  Future<void> _play(
    OpenListApi api,
    List<CloudFile> files,
    int start, {
    required bool resume,
    required bool subtitles,
    required bool danmaku,
    required String? filterDirectory,
    required Map<String, String>? environment,
  }) async {
    final binary = await executable();
    final previous = _process;
    if (previous != null) {
      previous.kill();
      await previous.exitCode;
    }
    final auth = await api.token();
    final proxy = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final tmp = await Directory.systemTemp.createTemp('dsh-mpv-');
    final playlist = File(p.join(tmp.path, 'playlist.m3u8'));
    final base = Uri.parse('http://127.0.0.1:${proxy.port}/');
    await playlist.writeAsString(playlistText(base, files), flush: true);
    proxy.listen((request) async {
      final index = int.tryParse(request.uri.pathSegments.singleOrNull ?? '');
      if (index == null || index < 0 || index >= files.length) {
        request.response.statusCode = HttpStatus.notFound;
        await request.response.close();
        return;
      }
      try {
        final uri = await api.signedPlayback(files[index].path, auth);
        await request.response.redirect(uri);
      } catch (_) {
        request.response.statusCode = HttpStatus.badGateway;
        await request.response.close();
      }
    });
    final pipeName =
        r'\\.\pipe\dsh-mpv-'
        '$pid-${DateTime.now().microsecondsSinceEpoch}';
    Process started;
    try {
      started = await Process.start(
        binary,
        [
          '--input-ipc-server=$pipeName',
          '--playlist=${playlist.path}',
          '--playlist-start=$start',
          '--pause',
          '--force-window=immediate',
          if (!subtitles) '--sid=no',
          if (danmaku) '--secondary-sub-visibility=yes',
          if (filterDirectory != null) '--vf=vapoursynth=rife.vpy',
          ...processOptions,
        ],
        workingDirectory: filterDirectory,
        environment: environment,
      );
    } catch (_) {
      await proxy.close(force: true);
      await tmp.delete(recursive: true);
      rethrow;
    }
    _process = started;
    unawaited(started.stdout.drain<void>());
    unawaited(started.stderr.drain<void>());
    var ended = false;
    _Pipe? pipe;
    Timer? timer;
    Future<void> progress = Future.value();
    unawaited(
      started.exitCode.then((_) async {
        ended = true;
        timer?.cancel();
        pipe?.close();
        if (_process == started) _process = null;
        await progress;
        await proxy.close(force: true);
        await tmp.delete(recursive: true);
      }),
    );
    for (var attempt = 0; attempt < 60 && !ended && pipe == null; attempt++) {
      pipe = _Pipe.tryOpen(pipeName);
      if (pipe == null) {
        await Future<void>.delayed(const Duration(milliseconds: 75));
      }
    }
    if (ended || pipe == null) {
      started.kill();
      throw StateError('无法连接 mpv 播放窗口');
    }
    final connected = pipe;
    var position = start;
    var lastStoredSecond = -5;
    var firstLoad = true;
    var playable = false;
    final savedPosition = resume ? await database.resumeAt(files[start]) : null;
    if (ended) return;
    connected.send(['observe_property', 1, 'playlist-playing-pos']);
    connected.send(['observe_property', 2, 'time-pos']);
    connected.send(['get_property', 'path'], requestId: 5);
    int? sidecarIndex;
    Future<void> attachSidecars(int current) async {
      if ((!subtitles && !danmaku) || sidecarIndex == current) return;
      sidecarIndex = current;
      try {
        final sidecars = await loadSidecars(
          api,
          auth,
          files[current],
          tmp,
          current,
          subtitles: subtitles,
          danmaku: danmaku,
        );
        if (ended || position != current || !playable) return;
        if (sidecars.subtitle case final subtitle?) {
          connected.send(['sub-add', subtitle.path, 'select']);
        }
        if (sidecars.comments case final comments?) {
          connected.send(['sub-add', comments.path, 'auto']);
          connected.send([
            'get_property',
            'track-list',
          ], requestId: 2000 + current);
        }
      } on Object {
        // Sidecars are optional and a failing attachment never stops playback.
      }
    }

    void handleLoaded() {
      playable = true;
      if (firstLoad &&
          position == start &&
          savedPosition != null &&
          savedPosition > 0) {
        connected.send(['seek', savedPosition, 'absolute+exact']);
      }
      if (firstLoad) connected.send(['set_property', 'pause', false]);
      firstLoad = false;
      unawaited(attachSidecars(position));
    }

    timer = Timer.periodic(const Duration(milliseconds: 150), (_) {
      try {
        for (final message in connected.messages()) {
          if (message['event'] == 'file-loaded') handleLoaded();
          if (message['request_id'] == 2000 + position &&
              message['data'] is List) {
            for (final track in (message['data'] as List).whereType<Map>()) {
              if (track['type'] == 'sub' &&
                  track['external-filename']?.toString().endsWith(
                        'danmaku-$position.ass',
                      ) ==
                      true &&
                  track['id'] is int) {
                connected.send([
                  'set_property',
                  'secondary-sid',
                  track['id'] as int,
                ]);
                if (!subtitles) connected.send(['set_property', 'sid', 'no']);
              }
            }
          }
          if (message['request_id'] == 5 &&
              message['data'] is String &&
              firstLoad) {
            handleLoaded();
          }
          if (message['event'] == 'end-file') {
            playable = false;
            sidecarIndex = null;
          }
          if (message['event'] != 'property-change') continue;
          final data = message['data'];
          if (message['name'] == 'playlist-playing-pos' &&
              data is int &&
              data >= 0 &&
              data < files.length &&
              data != position) {
            position = data;
            lastStoredSecond = -5;
          }
          if (message['name'] == 'time-pos' &&
              data is num &&
              data.isFinite &&
              playable &&
              (data.toInt() - lastStoredSecond).abs() >= 5) {
            lastStoredSecond = data.toInt();
            final file = files[position];
            progress = progress
                .then((_) => database.remember(file, data.toDouble()))
                .catchError((Object _) {});
          }
        }
      } on Object {
        timer?.cancel();
        connected.close();
      }
    });
  }

  void close() => _process?.kill();
}

class _Pipe {
  _Pipe(this.handle);
  final HANDLE handle;
  final List<int> _pending = [];
  bool _closed = false;

  static _Pipe? tryOpen(String name) {
    final path = name.toNativeUtf16();
    try {
      final result = CreateFile(
        PCWSTR(path.cast()),
        GENERIC_READ | GENERIC_WRITE,
        FILE_SHARE_MODE(0),
        null,
        OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL,
        null,
      );
      return result.value == INVALID_HANDLE_VALUE ? null : _Pipe(result.value);
    } finally {
      calloc.free(path);
    }
  }

  void send(List<Object> command, {int? requestId}) {
    if (_closed) throw StateError('mpv 连接已结束');
    final encoded = utf8.encode(
      '${jsonEncode({'command': command, 'request_id': ?requestId})}\n',
    );
    final buffer = calloc<Uint8>(encoded.length);
    final wrote = calloc<Uint32>();
    try {
      buffer.asTypedList(encoded.length).setAll(0, encoded);
      if (!WriteFile(handle, buffer, encoded.length, wrote, null).value ||
          wrote.value != encoded.length) {
        throw StateError('无法向 mpv 发送命令');
      }
    } finally {
      calloc.free(buffer);
      calloc.free(wrote);
    }
  }

  List<Map<String, Object?>> messages() {
    if (_closed) return [];
    final available = calloc<Uint32>();
    final read = calloc<Uint32>();
    final buffer = calloc<Uint8>(16384);
    try {
      if (!PeekNamedPipe(handle, null, 0, null, available, null).value) {
        throw StateError('mpv 连接已结束');
      }
      if (available.value > 0) {
        final count = available.value.clamp(1, 16384);
        if (!ReadFile(handle, buffer, count, read, null).value) {
          throw StateError('无法读取 mpv 状态');
        }
        _pending.addAll(buffer.asTypedList(read.value));
      }
      if (_pending.length > 1024 * 1024) throw StateError('mpv 消息过大');
      final messages = <Map<String, Object?>>[];
      for (
        var newline = _pending.indexOf(10);
        newline >= 0;
        newline = _pending.indexOf(10)
      ) {
        final line = _pending.sublist(0, newline);
        _pending.removeRange(0, newline + 1);
        if (line.isEmpty) continue;
        final json = jsonDecode(utf8.decode(line));
        if (json is Map<String, Object?>) messages.add(json);
      }
      return messages;
    } finally {
      calloc.free(available);
      calloc.free(read);
      calloc.free(buffer);
    }
  }

  void close() {
    if (_closed) return;
    _closed = true;
    CloseHandle(handle);
  }
}
