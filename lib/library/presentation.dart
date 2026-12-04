import 'package:path/path.dart' as p;

import 'cloud.dart';
import 'cloud_metadata.dart';
import 'media.dart';

String cloudDisplayName(CloudFile file) {
  final source = p.posix.basenameWithoutExtension(file.path);
  final cleaned = cleanReleaseName(source, file: true).title;
  return cleaned.isEmpty ? source : cleaned;
}

class PlayGroup {
  PlayGroup(this.label, this.files, this.number, {this.partNumber});
  final String label;
  final List<CloudFile> files;
  final int? number;
  final int? partNumber;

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
  if (item.kind == MediaKind.movie) return _movieGroups(item, files);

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
    if (!special && !namedBranch && file.episode != null) {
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
  for (final season in item.seasons.keys) {
    regular.putIfAbsent(season, () => []);
  }
  return [
    for (final season in regular.keys.toList()..sort())
      PlayGroup('第 $season 季', regular[season]!, season),
    for (final entry in parts.entries) PlayGroup(entry.key, entry.value, null),
  ];
}

List<PlayGroup> _movieGroups(MediaTitle item, List<CloudFile> files) {
  final named = <(String, int?), List<CloudFile>>{};
  final labels = <(String, int?), String>{};
  final numbers = <(String, int?), int?>{};
  final knownYears = <String, Set<int>>{};
  final entries = [for (final file in files) (file, _movieName(item, file))];
  for (final (_, release) in entries) {
    if (release.year case final year?) {
      knownYears.putIfAbsent(release.key, () => <int>{}).add(year);
    }
  }
  for (final (file, release) in entries) {
    final years = knownYears[release.key];
    final year = release.year ?? (years?.length == 1 ? years!.single : null);
    final key = (
      release.key.isEmpty ? file.name.toLowerCase() : release.key,
      year,
    );
    named.putIfAbsent(key, () => []).add(file);
    labels.putIfAbsent(
      key,
      () => release.title.isEmpty ? file.name : release.title,
    );
    numbers[key] = _numberForPart(item.title, release.title);
  }
  return [
    for (final entry in named.entries)
      PlayGroup(
        labels[entry.key]!,
        entry.value,
        null,
        partNumber: numbers[entry.key],
      ),
  ]..sort((a, b) {
    final order = (a.partNumber ?? 100).compareTo(b.partNumber ?? 100);
    return order == 0 ? a.label.compareTo(b.label) : order;
  });
}

ReleaseName _movieName(MediaTitle item, CloudFile file) {
  final source = cleanReleaseName(
    p.posix.basenameWithoutExtension(file.path),
    file: true,
  );
  if (!file.path.startsWith('${file.group}/')) return source;
  final paths = file.path.substring(file.group.length + 1).split('/');
  for (final directory in paths.take(paths.length - 1)) {
    final name = cleanReleaseName(directory);
    if (name.key.isNotEmpty &&
        name.key != titleKey(item.title) &&
        (name.year != null || _numberForPart(item.title, name.title) != null)) {
      return ReleaseName(name.title, name.year ?? source.year);
    }
  }
  return source;
}

int? _numberForPart(String title, String part) {
  final base = titleKey(title);
  final key = titleKey(part);
  if (base.isEmpty || !key.startsWith(base) || key == base) return null;
  final number = RegExp(r'^(?:第)?([1-9]\d?)(?:[^0-9]|$)')
      .firstMatch(key.substring(base.length));
  return number == null ? null : int.tryParse(number[1]!);
}

String? collectionLabel(MediaTitle item, List<CloudFile> files) {
  if (files.isEmpty) return null;
  final groups = playGroups(item, files);
  if (item.kind == MediaKind.movie) {
    final expected = item.totalParts;
    if (groups.length == 1 && (expected == null || expected <= 1)) return null;
    if (expected == null) return '已有 ${groups.length} 部';
    final inSeries = groups
        .map((group) => group.partNumber)
        .whereType<int>()
        .where((part) => part <= expected)
        .toSet();
    final knownExtras = groups
        .where((group) => (group.partNumber ?? 0) > expected)
        .length;
    if (inSeries.length == expected) {
      return knownExtras == 0
          ? '全 $expected 部'
          : '全 $expected 部 · 另 $knownExtras 部';
    }
    if (inSeries.isNotEmpty && inSeries.length + knownExtras == groups.length) {
      return '${inSeries.length}/$expected 部';
    }
    return '已有 ${groups.length} 部';
  }
  final seasons = groups.where((group) => group.number != null).toList();
  if (seasons.isEmpty) return null;
  if (item.seasons.length > 1 &&
      seasons.every((group) => item.seasons.containsKey(group.number))) {
    var total = 0;
    var aired = 0;
    final collected = <int>[];
    for (final entry
        in item.seasons.entries.toList()
          ..sort((a, b) => a.key.compareTo(b.key))) {
      final group = seasons
          .where((part) => part.number == entry.key)
          .firstOrNull;
      collected.addAll(
        _episodeNumbers(group)
            .where((episode) => episode > 0 && episode <= entry.value.total)
            .map((episode) => total + episode),
      );
      total += entry.value.total;
      aired += entry.value.aired;
    }
    return EpisodeCoverage(
      have: collected,
      total: total,
      aired: aired,
      ongoing: aired < total,
    ).label;
  }
  if (seasons.length == 1 && item.seasons.length <= 1) {
    return seasonCoverage(item, seasons.single)?.label;
  }
  return '已有 ${seasons.expand((group) => group.queue).length} 集';
}

Iterable<int> _episodeNumbers(PlayGroup? group) =>
    group?.queue.map((file) => file.episode).whereType<int>() ?? const [];

EpisodeCoverage? seasonCoverage(MediaTitle item, PlayGroup? group) {
  final number = group?.number;
  if (number == null) return null;
  final have = _episodeNumbers(group);
  final season = item.seasons[number];
  if (season != null) {
    return EpisodeCoverage(
      have: have,
      total: season.total,
      aired: season.aired,
      ongoing: season.aired < season.total,
    );
  }
  final known = (seasonInTitle(item.title) ?? 1) == number;
  return EpisodeCoverage(
    have: have,
    total: known ? item.totalEpisodes : null,
    aired: known ? item.airedEpisodes : null,
    ongoing: known && item.ongoing == true,
  );
}
