import 'package:path/path.dart' as p;

import 'cloud.dart';
import 'media.dart';

String cloudDisplayName(CloudFile file) {
  final source = p.posix.basenameWithoutExtension(file.path);
  final tokens = RegExp(
    r'(?:\b(?:480p|720p|1080p|2160p|4k|web[- .]?dl|bluray|hdr10?|x26[45]|h[. ]?26[45]|hevc|aac)\b).*',
    caseSensitive: false,
  );
  final cleaned = source
      .replaceFirst(tokens, '')
      .replaceAll(RegExp(r'[._ ]+$'), '')
      .trim();
  return cleaned.isEmpty ? source : cleaned;
}

class PlayGroup {
  PlayGroup(this.label, this.files, this.number);
  final String label;
  final List<CloudFile> files;
  final int? number;

  List<CloudFile> get queue {
    if (number == null &&
        files.where((file) => file.episode != null).length < 2) {
      return files;
    }
    final episodes = <int, CloudFile>{};
    for (final file in files) {
      if (file.episode case final episode?) {
        episodes.putIfAbsent(episode, () => file);
      }
    }
    final all = episodes.values.toList()
      ..sort((a, b) => a.episode!.compareTo(b.episode!));
    return all.isEmpty ? files : all;
  }
}

List<PlayGroup> playGroups(MediaTitle item, List<CloudFile> files) {
  final regular = <int, List<CloudFile>>{};
  final parts = <String, List<CloudFile>>{};
  final specialMarker = RegExp(
    r'特别篇|番外|剧场版|\bOVA\b|\bSP\b|\bSpecials?\b',
    caseSensitive: false,
  );
  for (final file in files) {
    final relative = file.path.startsWith('${file.group}/')
        ? file.path.substring(file.group.length + 1)
        : file.name;
    final special = file.season == 0 || specialMarker.hasMatch(relative);
    final top = relative.contains('/') ? relative.split('/').first : '';
    final namedBranch =
        top.isNotEmpty &&
        file.season == null &&
        !RegExp(
          r'^(正片|视频|剧集|\d+[Pp]|4K|UHD|HDR)$',
          caseSensitive: false,
        ).hasMatch(top);
    if (item.kind != MediaKind.movie &&
        !special &&
        !namedBranch &&
        file.episode != null) {
      regular.putIfAbsent(file.season ?? 1, () => []).add(file);
      continue;
    }
    final parent = p.posix.basename(p.posix.dirname(file.path));
    final key = file.episode != null && namedBranch
        ? top
        : file.episode != null &&
              file.path != file.group &&
              parent != p.posix.basename(file.group) &&
              !specialMarker.hasMatch(parent)
        ? parent
        : cloudDisplayName(file);
    parts.putIfAbsent(key, () => []).add(file);
  }
  return [
    for (final season in regular.keys.toList()..sort())
      PlayGroup('第 $season 季', regular[season]!, season),
    for (final entry in parts.entries) PlayGroup(entry.key, entry.value, null),
  ];
}

String? collectionLabel(MediaTitle item, List<CloudFile> files) {
  if (files.isEmpty) return null;
  final groups = playGroups(item, files);
  if (item.kind == MediaKind.movie) {
    final expected = item.totalParts;
    if (groups.length == 1 && (expected == null || expected <= 1)) return null;
    if (expected == null) return '已有 ${groups.length} 部';
    if (groups.length == expected) return '全 $expected 部';
    return '${groups.length}/$expected 部';
  }
  final seasons = groups.where((group) => group.number != null).toList();
  if (seasons.isEmpty) return null;
  if (seasons.length != 1) {
    return '已有 ${seasons.expand((group) => group.queue).length} 集';
  }
  return EpisodeCoverage(
    have: seasons.single.queue.map((file) => file.episode).whereType<int>(),
    total: item.totalEpisodes,
    aired: item.airedEpisodes,
    ongoing: item.ongoing ?? false,
  ).label;
}

List<int>? missingEpisodes(MediaTitle item, List<CloudFile> files) {
  if (item.kind == MediaKind.movie || item.totalEpisodes == null) return null;
  final seasons = playGroups(
    item,
    files,
  ).where((group) => group.number != null).toList();
  if (seasons.length != 1 || seasons.single.number != 1) return null;
  return EpisodeCoverage(
    have: seasons.single.queue.map((file) => file.episode).whereType<int>(),
    total: item.totalEpisodes,
    aired: item.airedEpisodes,
    ongoing: item.ongoing ?? false,
  ).missing;
}
