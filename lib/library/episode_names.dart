import 'package:path/path.dart' as p;

final videoExtension = RegExp(
  r'\.(mkv|mp4|webm|m2ts|avi|mov|ts|wmv|flv|m4v)$',
  caseSensitive: false,
);

final shortEpisode = RegExp(
  r'^(?:ep?|episode)?[._ -]*([0-9]{1,3})(?:[._ -]|$)',
  caseSensitive: false,
);

final _seasonFolder = RegExp(
  r'第\s*([一二三四五六七八九十\d]+)\s*季|(?:^|[/ ._-])(?:season[ ._-]*|s)(\d+)(?:$|(?=[/ ._-]))',
  caseSensitive: false,
);

final _episode = RegExp(
  r'\bS(\d{1,2})[ ._-]*E(\d{1,4})\b|第\s*(\d{1,4})\s*集|\bE(?:P)?(\d{1,4})\b',
  caseSensitive: false,
);

int? seasonFromDirectory(String directory) {
  if (RegExp(
    r'特别篇|番外|剧场版|\bOVA\b|\bSpecials?\b',
    caseSensitive: false,
  ).hasMatch(directory)) {
    return 0;
  }
  final season = _seasonFolder.allMatches(directory).lastOrNull;
  return parseSeasonNumber(season?[1] ?? season?[2] ?? '');
}

int? parseSeasonNumber(String value) {
  final number = int.tryParse(value);
  if (number != null) return number;
  const digits = '一二三四五六七八九';
  final parts = value.split('十');
  if (parts.length == 1) {
    final position = digits.indexOf(value);
    return value.length == 1 && position >= 0 ? position + 1 : null;
  }
  if (parts.length != 2 ||
      !parts.every(
        (part) => part.isEmpty || part.length == 1 && digits.contains(part),
      )) {
    return null;
  }
  return (parts.first.isEmpty ? 1 : digits.indexOf(parts.first) + 1) * 10 +
      (parts.last.isEmpty ? 0 : digits.indexOf(parts.last) + 1);
}

({int? season, int? episode}) episodeFromName(
  String name, {
  int? season,
  bool allowBareNumber = false,
}) {
  final stem = p.posix.basenameWithoutExtension(name);
  final explicit = _episode.allMatches(stem).toList();
  final found = explicit.singleOrNull;
  final bare = explicit.isEmpty && allowBareNumber
      ? shortEpisode.firstMatch(stem)
      : null;
  final number = found?[2] ?? found?[3] ?? found?[4] ?? bare?[1];
  return (
    season: int.tryParse(found?[1] ?? '') ?? season,
    episode: int.tryParse(number ?? ''),
  );
}
