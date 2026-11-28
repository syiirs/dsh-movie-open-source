import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:drift/native.dart';
import 'package:dsh_movie/library/catalog.dart';
import 'package:dsh_movie/library/cloud.dart';
import 'package:dsh_movie/library/database.dart';
import 'package:dsh_movie/playback/mpv.dart';
import 'package:dsh_movie/runtime/secret_store.dart';
import 'package:dsh_movie/runtime/windows_http.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final enabled = Platform.environment['DSH_RUN_LOCAL_SMOKE'] == '1';
  if (enabled) useWindowsNetworkSettings();

  test(
    '真实 OpenList 可以用隔离配置启动和读取挂载',
    () async {
      final path = Platform.environment['DSH_OPENLIST_EXE'];
      if (path == null) fail('需要通过 DSH_OPENLIST_EXE 提供 OpenList 路径');
      final temp = await Directory.systemTemp.createTemp('dsh-openlist-test-');
      addTearDown(() async {
        for (var i = 0; i < 20; i++) {
          try {
            await temp.delete(recursive: true);
            return;
          } on FileSystemException {
            await Future<void>.delayed(const Duration(milliseconds: 100));
          }
        }
      });
      final managed = ManagedOpenList(
        Directory('${temp.path}/openlist'),
        executable: () async => path,
        secrets: SecretStore(Directory('${temp.path}/credentials')),
      );
      addTearDown(managed.close);
      final service = await managed.start();
      expect(service.base.host, '127.0.0.1');
      expect(managed.running, isTrue);
      final token = await service.token();
      expect(await service.storage(CloudProvider.baidu, token), isNull);
      expect(await service.storage(CloudProvider.quark, token), isNull);
    },
    skip: !enabled || !Platform.isWindows,
    timeout: const Timeout(Duration(seconds: 45)),
  );

  test(
    '真实签名目录可以同步并按标题查询',
    () async {
      final db = LibraryDatabase(NativeDatabase.memory());
      addTearDown(db.close);
      final sync = CatalogSync(
        database: db,
        publicKey: await File('assets/catalog-public.pem').readAsString(),
      );
      addTearDown(sync.close);
      final count = await sync.refresh();
      expect(count, greaterThan(10000));
      expect(await db.catalogCount(), count);
      final titles = await db.catalog(search: '绝命毒师');
      expect(titles, isNotEmpty);
      expect(
        titles.any((title) => title.primaryRating?.source != null),
        isTrue,
      );
    },
    skip: !enabled,
    timeout: const Timeout(Duration(minutes: 2)),
  );

  test(
    'Windows mpv 实际请求第 7 集并记录该集',
    () async {
      final mpv = Platform.environment['DSH_MPV_EXE'];
      if (mpv == null) fail('需要通过 DSH_MPV_EXE 提供测试播放器');
      final db = LibraryDatabase(NativeDatabase.memory());
      addTearDown(db.close);
      final host = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => host.close(force: true));
      final requested = <String>[];
      final wav = _silentWav();
      host.listen((request) async {
        final response = request.response;
        switch (request.uri.path) {
          case '/api/auth/login':
            await request.drain<void>();
            response.write('{"code":200,"data":{"token":"fixture"}}');
          case '/api/fs/get':
            final data =
                jsonDecode(await utf8.decoder.bind(request).join()) as Map;
            requested.add(data['path'] as String);
            response.write('{"code":200,"data":{"sign":""}}');
          default:
            response.headers.contentType = ContentType('audio', 'wav');
            response.contentLength = wav.length;
            response.add(wav);
        }
        await response.close();
      });
      final api = OpenListApi(
        Uri.parse('http://127.0.0.1:${host.port}'),
        'fixture',
      );
      addTearDown(api.close);
      final player = MpvPlayer(
        () async => mpv,
        db,
        processOptions: [
          '--no-config',
          '--vo=null',
          '--ao=null',
          '--force-window=no',
        ],
      );
      addTearDown(player.close);
      final entries = [
        for (final number in [1, 7, 8])
          CloudFile(
            provider: CloudProvider.baidu,
            path: '/baidu/测试剧/E$number.wav',
            title: '测试剧',
            group: '/baidu/测试剧',
            season: 1,
            episode: number,
          ),
      ];
      await player.play(api, entries, 1);
      final deadline = DateTime.now().add(const Duration(seconds: 16));
      while (DateTime.now().isBefore(deadline) &&
          await db.resumeAt(entries[1]) == null) {
        await Future<void>.delayed(const Duration(milliseconds: 200));
      }
      expect(requested.firstOrNull, entries[1].path);
      expect(await db.resumeAt(entries[0]), isNull);
      expect(await db.resumeAt(entries[1]), isNotNull);
    },
    skip: !enabled || !Platform.isWindows,
    timeout: const Timeout(Duration(seconds: 35)),
  );
}

Uint8List _silentWav() {
  const hz = 8000;
  const dataSize = hz * 2 * 18;
  final bytes = Uint8List(dataSize + 44);
  final data = ByteData.sublistView(bytes);
  bytes.setAll(0, ascii.encode('RIFF'));
  data.setUint32(4, dataSize + 36, Endian.little);
  bytes.setAll(8, ascii.encode('WAVEfmt '));
  data.setUint32(16, 16, Endian.little);
  data.setUint16(20, 1, Endian.little);
  data.setUint16(22, 1, Endian.little);
  data.setUint32(24, hz, Endian.little);
  data.setUint32(28, hz * 2, Endian.little);
  data.setUint16(32, 2, Endian.little);
  data.setUint16(34, 16, Endian.little);
  bytes.setAll(36, ascii.encode('data'));
  data.setUint32(40, dataSize, Endian.little);
  return bytes;
}
