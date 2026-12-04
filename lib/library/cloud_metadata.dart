import 'package:path/path.dart' as p;
import 'package:unorm_dart/unorm_dart.dart' as unicode;

import 'cloud.dart';
import 'media.dart';

final _titleKeySeparators = RegExp(r'[^\p{L}\p{N}]', unicode: true);
final _releaseYear = RegExp(r'(?:\(\s*|\s+)((?:19|20)\d{2})\s*\)?$');
final _releaseNotes = RegExp(
  r'(?:^|[\s._+\[【()\]】])(?:480p|720p|1080[pi]|2160p|4k|uhd|blu[ .-]?ray|remux|web[ .-]?dl|hdr(?:10)?|dovi|hevc|x26[45]|h[ .]?26[45]|sdr|\d{2,3}帧|外挂|内嵌|内封|中字|简繁字幕|硬字幕|软字幕|中英双语|国粤英|国英台|国英双|粤国双|杜比|蓝光)(?=[^a-z0-9]|$)',
  caseSensitive: false,
);
final _collectionSuffix = RegExp(
  r'\s*(?:系列\s*(?:[一二三四五六七八九十\d]+部)?(?:合集)?|(?:全\s*)?\d+\s*(?:[-+~至]\s*\d+)+\s*[季部]?(?:全|合集)?|(?:全\s*)?\d+\s*[季部](?:全|合集)?|(?:全\s*)?[一二三四五六七八九十]+部合集|全\d+集(?:已完结)?|\d+集(?:已完结|全))(?:\s*\+\s*[^\s]+)*$',
  caseSensitive: false,
);
final _seasonSuffix = RegExp(
  r'[\s._]*(?:(?:第\s*([一二三四五六七八九十\d]+)\s*季)|\b(?:season|s)\s*(\d{1,2}))$',
  caseSensitive: false,
);
final _fileEpisodeSuffix = RegExp(
  r'[\s._-]+(?:s\d{1,2}[._ -]*e\d{1,4}|e\d{1,4}|第\s*\d{1,4}\s*集)$',
  caseSensitive: false,
);
final _cjk = RegExp(r'[\u3400-\u9fff]');
final _trimEnd = RegExp(r'[\s._+\])》】」}]+$');

String titleKey(String text) =>
    unicode.nfkc(text).toLowerCase().replaceAll(_titleKeySeparators, '');

int? seasonInTitle(String text) {
  final match = _seasonSuffix.firstMatch(unicode.nfkc(text).trim());
  if (match == null) return null;
  const digits = '一二三四五六七八九';
  final value = match.group(1) ?? match.group(2)!;
  final number = int.tryParse(value);
  if (number != null) return number;
  if (value.length == 1 && digits.contains(value)) {
    return digits.indexOf(value) + 1;
  }
  if (value == '十') return 10;
  final parts = value.split('十');
  if (parts.length == 2 &&
      parts.every((part) => part.isEmpty || digits.contains(part))) {
    return (parts.first.isEmpty ? 1 : digits.indexOf(parts.first) + 1) * 10 +
        (parts.last.isEmpty ? 0 : digits.indexOf(parts.last) + 1);
  }
  return null;
}

class ReleaseName {
  const ReleaseName(this.title, this.year);
  final String title;
  final int? year;

  String get key => titleKey(title);
}

ReleaseName cleanReleaseName(String raw, {bool file = false}) {
  var text = unicode.nfkc(raw).trim();
  text = text.replaceFirst(
    RegExp(
      r'^(?:[\[【](?:韩剧|美剧|日剧|国剧|国产剧|国漫|日漫|动漫|电影|动画电影|台剧|港剧)[\]】]\s*)+',
      caseSensitive: false,
    ),
    '',
  );
  text = text.replaceFirst(
    RegExp(r'^阳光电影\s*dygod\.org[.\s]+', caseSensitive: false),
    '',
  );
  text = text.replaceFirst(
    RegExp(r'^[A-Za-z]{1,2}[\s._-]*(?=[\u3400-\u9fff])'),
    '',
  );
  text = text.replaceAllMapped(
    RegExp(r'([\u3400-\u9fff])#[A-Za-z](?=[\u3400-\u9fff])'),
    (m) => m[1]!,
  );
  if (file) text = text.replaceAll(RegExp(r'[._]+'), ' ');
  text = text.replaceFirst(RegExp(r'^[\[【《「]+\s*'), '');
  final bracketSuffix = RegExp(
    r'[\]】]\s*[\[【](?=全\d|1080[Pp]|2160[Pp]|4[Kk]|国英|外挂)',
  ).firstMatch(text);
  if (bracketSuffix != null) text = text.substring(0, bracketSuffix.start);
  final notes = _releaseNotes.firstMatch(text);
  if (notes != null) text = text.substring(0, notes.start);
  text = text.replaceFirst(_trimEnd, '');
  if (file) text = text.replaceFirst(_fileEpisodeSuffix, '');
  text = text.replaceFirst(_collectionSuffix, '').replaceFirst(_trimEnd, '');
  final yearMatch = _releaseYear.firstMatch(text);
  final year = yearMatch == null || yearMatch.start == 0
      ? null
      : int.tryParse(yearMatch[1]!);
  if (year != null) {
    text = text.substring(0, yearMatch!.start).replaceFirst(_trimEnd, '');
  }
  return ReleaseName(text.trim(), year);
}

class CatalogCandidate {
  const CatalogCandidate(this.id, this.title, this.year, this.kind);
  final String id;
  final String title;
  final int? year;
  final MediaKind kind;
}

/// Exact title keys with conservative release-name cleanup. Candidates that
/// still disagree on the release or media type are left for manual matching.
class CloudTitleMatcher {
  CloudTitleMatcher(Iterable<CatalogCandidate> catalog) {
    for (final title in catalog) {
      _titles.putIfAbsent(titleKey(title.title), () => []).add(title);
    }
  }

  final _titles = <String, List<CatalogCandidate>>{};

  Map<(CloudProvider, String), String> match(Iterable<CloudFile> files) {
    final groups = <(CloudProvider, String), List<CloudFile>>{};
    for (final file in files) {
      groups.putIfAbsent((file.provider, file.group), () => []).add(file);
    }
    return {
      for (final entry in groups.entries) entry.key: ?_resolve(entry.value),
    };
  }

  String? _resolve(List<CloudFile> files) {
    final original = files.first.title;
    final explicitMovie = RegExp(r'剧场版|动画电影|大电影').hasMatch(original);
    final episodic =
        !explicitMovie &&
        files
                .where((file) => (file.episode ?? 0) > 0)
                .map((file) => (file.season, file.episode))
                .toSet()
                .length >=
            2;
    final name = cleanReleaseName(original);
    final exact = _pick(titleKey(original), name.year, episodic, explicitMovie);
    if (exact != null) return exact;
    final normalized = _lookup(name, episodic, explicitMovie);
    if (normalized != null) return normalized;

    // The filename can identify a standalone movie whose parent label is
    // ambiguous. Multiple videos can be variants or different works.
    if (files.length == 1 && !episodic) {
      final file = cleanReleaseName(
        p.posix.basenameWithoutExtension(files.single.path),
        file: true,
      );
      if (file.year != null && (name.year == null || name.year == file.year)) {
        return _lookup(file, false, explicitMovie);
      }
    }
    return null;
  }

  String? _lookup(ReleaseName name, bool episodic, bool movie) {
    final direct = _pick(name.key, name.year, episodic, movie);
    if (direct != null || _titles.containsKey(name.key)) return direct;
    // A bilingual directory can contain an appended original title.
    final boundary = RegExp(r'\s+(?=[A-Za-z\u3040-\u30ff\uac00-\ud7af])')
        .firstMatch(name.title);
    if (boundary != null) {
      final localized = name.title.substring(0, boundary.start);
      if (_cjk.hasMatch(localized)) {
        final localizedMatch = _pick(
          titleKey(localized),
          name.year,
          episodic,
          movie,
        );
        if (localizedMatch != null) return localizedMatch;
      }
    }
    final season = seasonInTitle(name.title);
    if (season != null && episodic) {
      final base = name.title.replaceFirst(_seasonSuffix, '');
      for (final value in ['$base 第$season季', '$base Season $season']) {
        final found = _pick(titleKey(value), name.year, true, false);
        if (found != null) return found;
      }
    }
    return null;
  }

  String? _pick(String key, int? year, bool episodic, bool movie) {
    if (key.length < 2) return null;
    final choices = (_titles[key] ?? const [])
        .where(
          (item) =>
              (!episodic || item.kind != MediaKind.movie) &&
              (!movie || item.kind == MediaKind.movie) &&
              (year == null || item.year == year),
        )
        .toList();
    return choices.length == 1 ? choices.single.id : null;
  }
}
