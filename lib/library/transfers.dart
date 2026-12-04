import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:path/path.dart' as p;

import 'cloud.dart';
import 'database.dart';
import 'episode_names.dart';
import 'media.dart';
import 'share_gateway.dart';

class MissingEpisodes {
  MissingEpisodes(this.season, Iterable<int> episodes)
    : episodes = Set.of(episodes);
  final int season;
  final Set<int> episodes;

  int? match(ShareEntry entry) {
    if (entry.directory || !videoExtension.hasMatch(entry.name)) return null;
    final context = seasonFromDirectory(p.posix.dirname(entry.path));
    if (context != null && context != season) return null;
    if (RegExp(
      r'预告|花絮|样片|\b(?:sample|trailer|extras?)\b|\d\s*[-~至]\s*\d',
      caseSensitive: false,
    ).hasMatch(entry.name)) {
      return null;
    }
    final parsed = episodeFromName(
      entry.name,
      season: context,
      allowBareNumber: context == season,
    );
    final episode = parsed.episode;
    return (parsed.season ?? 1) == season && episodes.contains(episode)
        ? episode
        : null;
  }
}

class TransferPreview {
  TransferPreview({
    required this.title,
    required this.input,
    required this.directory,
    String? destination,
    this.missing,
    required this.gateway,
    required this.plan,
    required this.database,
    required this.api,
    required this.checkFiles,
  }) : destination = destination ?? directory;

  final MediaTitle title;
  final ShareInput input;
  final String directory;
  final String destination;
  final MissingEpisodes? missing;
  final ShareGateway gateway;
  final SharePlan plan;
  final LibraryDatabase database;
  final OpenListApi api;
  final Future<void> Function() checkFiles;

  List<ShareEntry> candidates(SharePlan source) => [
    for (final entry in source.files)
      if (missing == null || entry.directory || missing!.match(entry) != null)
        entry,
  ];

  Future<bool> commit(List<ShareEntry> chosen, {SharePlan? source}) async {
    final selectedPlan = source ?? plan;
    if (chosen.isEmpty ||
        chosen.any((entry) => !selectedPlan.files.contains(entry))) {
      throw const FormatException('请选择要转存的条目');
    }
    if (missing case final gap?) {
      final episodes = chosen.map(gap.match).toSet();
      if (episodes.contains(null) || episodes.length != chosen.length) {
        throw const FormatException('请为每个缺集选择一个视频版本');
      }
    }
    final path = libraryPath(input.provider, destination);
    final identity = [
      input.provider.name,
      input.url.path,
      path,
      title.id,
      ...(chosen.map((entry) => entry.id).toList()..sort()),
    ];
    final key = 'transfer.${sha256.convert(utf8.encode(jsonEncode(identity)))}';
    final token = await api.token();
    final existing = await database.preference(key);
    if (existing == 'ready') return true;
    if (existing == null) {
      if (destination != directory) {
        final root = libraryPath(input.provider, directory);
        var parent = root;
        for (final segment in path.substring(root.length + 1).split('/')) {
          final entries = await api.list(parent, token, refresh: true);
          final entry = entries
              .where((item) => item['name'] == segment)
              .firstOrNull;
          parent = '$parent/$segment';
          if (entry == null) {
            await api.makeDirectory(parent, token);
          } else if (entry['is_dir'] != true) {
            throw const FormatException('目标位置已有同名文件');
          }
        }
      }
      final before = await api.list(path, token, refresh: true);
      final names = before.map((item) => item['name']).toSet();
      if (chosen.any((entry) => names.contains(entry.name))) {
        throw const FormatException('目标目录已有同名条目，请先核对现有资源');
      }
      // If the client exits after submitting the remote operation, retry
      // checks the directory again instead of submitting a duplicate.
      await database.setPreference(key, 'submitted');
      try {
        await selectedPlan.submit(chosen);
      } on TransferRejected {
        await database.clearPreference(key);
        rethrow;
      }
    }
    final targets = chosen.map((entry) => '$path/${entry.name}').toSet();
    for (var attempt = 0; attempt < 6; attempt++) {
      final directoryContents = await api.list(path, token, refresh: true);
      final actualNames = directoryContents
          .map((entry) => '$path/${entry['name']}')
          .toSet();
      if (actualNames.containsAll(targets)) {
        await checkFiles();
        final seen = await database.cloudFiles(provider: input.provider);
        final videos = seen
            .where(
              (video) => targets.any(
                (target) =>
                    video.path == target || video.path.startsWith('$target/'),
              ),
            )
            .toList();
        if (videos.isNotEmpty &&
            targets.every(
              (target) => videos.any(
                (video) =>
                    video.path == target || video.path.startsWith('$target/'),
              ),
            ) &&
            (missing == null ||
                videos.every(
                  (video) =>
                      video.season == missing!.season &&
                      missing!.episodes.contains(video.episode),
                ))) {
          await database.bindCloudRecords(videos, title.id);
          await database.setPreference(key, 'ready');
          return true;
        }
      }
      if (attempt < 5) await Future<void>.delayed(const Duration(seconds: 2));
    }
    return false;
  }

  void close() => gateway.close();
}
