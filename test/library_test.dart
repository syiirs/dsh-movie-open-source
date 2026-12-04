import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:drift/native.dart';
import 'package:dsh_movie/library/catalog.dart';
import 'package:dsh_movie/library/cloud.dart';
import 'package:dsh_movie/library/cloud_metadata.dart';
import 'package:dsh_movie/library/database.dart';
import 'package:dsh_movie/library/media.dart';
import 'package:dsh_movie/library/presentation.dart';
import 'package:dsh_movie/playback/mpv.dart';
import 'package:dsh_movie/playback/sidecars.dart';
import 'package:dsh_movie/runtime/config_archive.dart';
import 'package:dsh_movie/runtime/windows_http.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

CloudFile _file(CloudProvider provider, String name, int episode) => CloudFile(
  provider: provider,
  path: '${provider.mount}/测试剧/$name',
  group: '${provider.mount}/测试剧',
  title: '测试剧',
  season: 1,
  episode: episode,
);

void main() {
  test('从网盘发布名称匹配有年份和类型限制的目录记录', () async {
    final db = LibraryDatabase(NativeDatabase.memory());
    addTearDown(db.close);
    final star = MediaTitle(
      id: 'star',
      title: '星际穿越',
      kind: MediaKind.movie,
      year: 2014,
      cover: Uri.parse('https://image.tmdb.org/t/p/w342/test.jpg'),
    );
    await db.replaceCatalog([
      star,
      const MediaTitle(
        id: 'star-other',
        title: '星际穿越',
        kind: MediaKind.movie,
        year: 1990,
      ),
      const MediaTitle(
        id: 'unknown',
        title: '相同片名',
        kind: MediaKind.movie,
        year: 1990,
      ),
      const MediaTitle(
        id: 'unknown-2',
        title: '相同片名',
        kind: MediaKind.movie,
        year: 2015,
      ),
      const MediaTitle(
        id: 'tv',
        title: '超能路人甲',
        kind: MediaKind.series,
        year: 2026,
      ),
      const MediaTitle(
        id: 'movie',
        title: '超能路人甲',
        kind: MediaKind.movie,
        year: 2026,
      ),
      const MediaTitle(
        id: 'year-title',
        title: '请回答1988',
        kind: MediaKind.series,
        year: 2015,
      ),
    ], 'fixture');
    CloudFile file(String title, String name, {int? episode}) => CloudFile(
      provider: CloudProvider.baidu,
      path: '/baidu/影视/$title/$name',
      group: '/baidu/影视/$title',
      title: title,
      season: episode == null ? null : 1,
      episode: episode,
    );
    final results = await db.inferredCloudMatches([
      file('X 星际穿越（2014）中英双语 4K', 'video.mkv'),
      file('相同片名', 'video.mkv'),
      file('【韩剧】超能路人甲', 'S01E01.mkv', episode: 1),
      file('【韩剧】超能路人甲', 'S01E02.mkv', episode: 2),
      file('Q请回答1988(2015) 20集已完结 中字', 'S01E01.mkv', episode: 1),
      file('Q请回答1988(2015) 20集已完结 中字', 'S01E02.mkv', episode: 2),
    ]);
    expect(
      results.values.map((item) => item.id),
      unorderedEquals(['star', 'tv', 'year-title']),
    );
    expect(
      results.values.firstWhere((item) => item.id == 'star').cover,
      star.cover,
    );
    expect(cleanReleaseName('灵&笼').key, '灵笼');
    expect(cleanReleaseName('F1：狂飙.飞车（2025）').key, 'f1狂飙飞车');
    final bracketed = cleanReleaseName('【示例片（2026）】1080P 中字');
    expect((bracketed.title, bracketed.year), ('示例片', 2026));
  });

  test('合集主系列、额外分部和重复画质分别统计', () {
    const movie = MediaTitle(
      id: 'group',
      title: '示例电影',
      kind: MediaKind.movie,
      totalParts: 5,
    );
    CloudFile part(String dir, String name) => CloudFile(
      provider: CloudProvider.baidu,
      path: '/baidu/示例电影/$dir/$name',
      group: '/baidu/示例电影',
      title: '示例电影',
    );
    final files = [
      for (var i = 1; i <= 7; i++)
        part('示例电影$i（${2010 + i}）中英双语 4K', 'Example.$i.2160p.mkv'),
      part('示例电影2（2012）1080P', 'Example.2.1080p.mp4'),
    ];
    expect(playGroups(movie, files), hasLength(7));
    expect(playGroups(movie, files)[1].files, hasLength(2));
    expect(collectionLabel(movie, files), '全 5 部 · 另 2 部');
    expect(
      collectionLabel(movie, [files[0], files[1], files[4], files[5]]),
      '3/5 部',
    );
    expect(
      collectionLabel(movie, [files[0], part('分支（2023）', 'Spinoff.mkv')]),
      '已有 2 部',
    );
  });

  test('全集数只用于目录对应的剧季', () {
    const base = MediaTitle(
      id: 'base',
      title: '测试剧',
      kind: MediaKind.series,
      totalEpisodes: 12,
    );
    const season = MediaTitle(
      id: 's2',
      title: '测试剧 第二季',
      kind: MediaKind.series,
      totalEpisodes: 3,
    );
    final files = [
      for (var i = 1; i <= 2; i++)
        CloudFile(
          provider: CloudProvider.baidu,
          path: '/baidu/测试剧/S02E0$i.mkv',
          group: '/baidu/测试剧',
          title: '测试剧',
          season: 2,
          episode: i,
        ),
    ];
    expect(collectionLabel(base, files), '已有 2 集');
    expect(missingEpisodes(base, files), isNull);
    expect(collectionLabel(season, files), '2/3 集');
    expect(missingEpisodes(season, files), [3]);
  });
  test('导出授权用密码解密，错误密码无法读取', () async {
    final data = {'auth': 'fixture-token'};
    final encoded = await encodeConfig(
      data.cast<String, Object?>(),
      password: 'fixture-password',
    );
    expect(encoded, isNot(contains('fixture-token')));
    final parsed = await decodeConfig(encoded, password: 'fixture-password');
    expect(parsed.encrypted, isTrue);
    expect(parsed.settings, data);
    await expectLater(
      decodeConfig(encoded, password: 'wrong-password'),
      throwsFormatException,
    );
  });

  test('Windows HTTPS 代理独立于 HTTP 代理', () {
    final rule = windowsProxyRule(
      Uri.parse('https://image.tmdb.org/test'),
      'http=127.0.0.1:1234;https=127.0.0.1:4321',
    );
    expect(rule, 'PROXY 127.0.0.1:4321; DIRECT');
  });

  test('同名 XML 弹幕转成定时字幕并转义文本', () {
    final ass = renderDanmaku('<i><d p="1.2,1,25">弹幕 {bad}</d></i>');
    expect(ass, contains('0:00:01.20,0:00:07.20'));
    expect(ass, contains('弹幕  bad'));
    expect(ass, isNot(contains('{bad}')));
  });
  test('动画只显示有分的两个平台', () {
    const anime = MediaTitle(
      id: '1',
      title: '测试动漫',
      kind: MediaKind.anime,
      ratings: {RatingSource.bangumi: 8.1, RatingSource.tmdb: 8.3},
    );
    expect(anime.ratingCards.map((rating) => rating?.source), [
      RatingSource.bangumi,
      RatingSource.tmdb,
    ]);
    const movie = MediaTitle(
      id: '2',
      title: '测试电影',
      kind: MediaKind.movie,
      ratings: {RatingSource.tmdb: 8.3},
    );
    expect(movie.ratingCards.map((rating) => rating?.source), [
      RatingSource.tmdb,
      null,
    ]);
  });

  test('重复画质无法掩盖缺集，连载分别看已播和总集数', () {
    final missing = EpisodeCoverage(have: [1, 2, 2], total: 3);
    expect(missing.missing, [3]);
    expect(missing.label, '2/3 集');
    final ongoing = EpisodeCoverage(
      have: [1, 2],
      total: 6,
      aired: 2,
      ongoing: true,
    );
    expect(ongoing.label, '更新至 2 集 · 全 6 集');
  });

  test('旧版全网快照按正确的评分和来源导入', () {
    final json = {
      'items': [
        {'id': 'a', 'title': 'Ｆｉｌｍ', 'year': null, 'score': 8.2},
      ],
      'ratings': {
        'a': ['["Film",0,8.2]', 'TMDB'],
      },
    };
    final compressed = Uint8List.fromList(
      gzip.encode(utf8.encode(jsonEncode(json))),
    );
    expect(
      decodeCatalog(compressed, 1).single.primaryRating?.source,
      RatingSource.tmdb,
    );
    expect(() => decodeCatalog(compressed, 2), throwsFormatException);
  });

  test('更新百度索引保留夸克，重复扫描保留添加时间', () async {
    final db = LibraryDatabase(NativeDatabase.memory());
    addTearDown(db.close);
    final baidu = _file(CloudProvider.baidu, 'E01.mkv', 1);
    await db.replaceDrive(CloudProvider.baidu, [baidu]);
    final first = (await db.cloudFiles(provider: CloudProvider.baidu))
        .single
        .added;
    final quark = _file(CloudProvider.quark, 'E02.mkv', 2);
    await db.replaceDrive(CloudProvider.quark, [quark]);
    await db.replaceDrive(CloudProvider.baidu, [baidu]);
    expect(await db.cloudFiles(), hasLength(2));
    expect(
      (await db.cloudFiles(provider: CloudProvider.baidu)).single.added,
      first,
    );
    await db.replaceDrive(CloudProvider.baidu, []);
    expect((await db.cloudFiles()).single.provider, CloudProvider.quark);
  });

  test('目录验证失败时只恢复百度挂载', () async {
    const previous = {
      'id': 1,
      'mount_path': '/baidu',
      'driver': 'BaiduNetdisk',
      'addition': '{"refresh_token":"first"}',
    };
    final updated = <Map<String, Object?>>[];
    final api = OpenListApi(
      Uri.parse('http://127.0.0.1:5289'),
      'dummy',
      client: MockClient((req) async {
        return http.Response(
          jsonEncode(switch (req.url.path) {
            '/api/auth/login' => {
              'code': 200,
              'data': {'token': 'dummy'},
            },
            '/api/admin/storage/list' => {
              'code': 200,
              'data': {
                'content': [previous],
              },
            },
            '/api/admin/storage/get' => {'code': 200, 'data': previous},
            '/api/admin/storage/update' => () {
              updated.add(jsonDecode(req.body) as Map<String, Object?>);
              return {'code': 200};
            }(),
            _ => {'code': 500},
          }),
          200,
        );
      }),
    );
    addTearDown(api.close);
    await expectLater(
      api.save(CloudProvider.baidu, '/测试剧', {'refresh_token': 'wrong'}),
      throwsA(isA<OpenListException>()),
    );
    expect(updated, hasLength(2));
    expect(updated.first['addition'], '{"refresh_token":"wrong"}');
    expect(updated.last, previous);
  });

  test('mpv 列表保留全部可播集和稳定位置', () {
    final files = [
      _file(CloudProvider.baidu, 'S01E01.mkv', 1),
      _file(CloudProvider.quark, 'S01E07.mkv', 7),
    ];
    final playlist = playlistText(Uri.parse('http://127.0.0.1:5289/'), files);
    expect(playlist, contains('第 1 集 · S01E01.mkv\nhttp://127.0.0.1:5289/0'));
    expect(playlist, contains('第 7 集 · S01E07.mkv\nhttp://127.0.0.1:5289/1'));
  });
}
