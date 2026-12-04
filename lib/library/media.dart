enum MediaKind {
  movie('电影'),
  series('电视剧'),
  anime('动漫'),
  variety('综艺'),
  documentary('纪录片');

  const MediaKind(this.label);
  final String label;

  static MediaKind parse(Object? value) => switch (value) {
    '电影' || 'movie' => movie,
    '动画电影' || '剧场版' => movie,
    '动漫' || '动画' || 'anime' => anime,
    '综艺' => variety,
    '纪录片' => documentary,
    _ => series,
  };
}

enum RatingSource {
  douban('豆瓣'),
  tmdb('TMDB'),
  bangumi('Bangumi'),
  imdb('IMDB');

  const RatingSource(this.label);
  final String label;

  static RatingSource? parse(Object? value) {
    for (final source in values) {
      if (source.label.toLowerCase() == value?.toString().toLowerCase()) {
        return source;
      }
    }
    return null;
  }
}

class MediaRating {
  const MediaRating(this.value, this.source);

  final num value;
  final RatingSource? source;
  String get label => value.toStringAsFixed(1);
}

class MediaTitle {
  const MediaTitle({
    required this.id,
    required this.title,
    required this.kind,
    this.year,
    this.region = '',
    this.cover,
    this.backdrop,
    this.overview = '',
    this.genres = const [],
    this.rating,
    this.ratings = const {},
    this.totalEpisodes,
    this.totalParts,
    this.airedEpisodes,
    this.ongoing,
    this.seasons = const {},
    this.cast = const [],
  });

  final String id;
  final String title;
  final MediaKind kind;
  final int? year;
  final String region;
  final Uri? cover;
  final Uri? backdrop;
  final String overview;
  final List<String> genres;
  final num? rating;
  final Map<RatingSource, num> ratings;
  final int? totalEpisodes;
  final int? totalParts;
  final int? airedEpisodes;
  final bool? ongoing;
  final Map<int, ({int total, int aired})> seasons;
  final List<String> cast;

  List<MediaRating?> get ratingCards {
    final order = kind == MediaKind.anime
        ? [RatingSource.douban, RatingSource.bangumi, RatingSource.tmdb]
        : [RatingSource.douban, RatingSource.tmdb, RatingSource.bangumi];
    final selected = <MediaRating?>[
      for (final source in [...order, RatingSource.imdb])
        if (ratings[source] case final score?)
          if (_validScore(score)) MediaRating(score, source),
    ];
    if (selected.isEmpty && rating != null && _validScore(rating!)) {
      selected.add(MediaRating(rating!, null));
    }
    return List.unmodifiable([...selected, null, null].take(2));
  }

  MediaRating? get primaryRating => ratingCards.first;

  Map<String, Object?> toJson() => {
    'id': id,
    'title': title,
    'kind': kind.label,
    'year': year,
    'region': region,
    'cover': cover?.toString(),
    'backdrop': backdrop?.toString(),
    'intro': overview,
    'genres': genres,
    'score': rating,
    'scores': {
      for (final entry in ratings.entries) entry.key.label: entry.value,
    },
    'epCount': totalEpisodes,
    'colTotal': totalParts,
    'aired': airedEpisodes,
    'ongoing': ongoing,
    if (seasons.isNotEmpty)
      'seasons': {
        for (final entry in seasons.entries)
          '${entry.key}': {
            'total': entry.value.total,
            'aired': entry.value.aired,
          },
      },
    'cast': cast,
  };

  factory MediaTitle.fromJson(Map<String, Object?> json) {
    final id = json['id'];
    final title = json['title'];
    if (id is! String ||
        id.isEmpty ||
        title is! String ||
        title.trim().isEmpty) {
      throw const FormatException('影视目录包含无效条目');
    }
    final ratings = <RatingSource, num>{};
    final seasons = <int, ({int total, int aired})>{};
    if (json['seasons'] case final Map values) {
      for (final entry in values.entries) {
        final number = int.tryParse('${entry.key}');
        final value = entry.value;
        if (number == null || number < 1 || value is! Map) continue;
        final total = _positiveInt(value['total']);
        final aired = value['aired'];
        if (total != null && aired is int && aired >= 0 && aired <= total) {
          seasons[number] = (total: total, aired: aired);
        }
      }
    }
    final scores = json['scores'];
    if (scores is Map) {
      for (final entry in scores.entries) {
        final source = RatingSource.parse(entry.key);
        final value = entry.value;
        if (source != null && value is num && _validScore(value)) {
          ratings[source] = value;
        }
      }
    }
    return MediaTitle(
      id: id,
      title: title.trim(),
      kind: MediaKind.parse(json['kind']),
      year: _positiveInt(json['year']),
      region: _string(json['region']),
      cover: _imageUrl(json['cover']),
      backdrop: _imageUrl(json['backdrop']),
      overview: _string(json['intro']),
      genres: switch (json['genres']) {
        final List<Object?> list => List.unmodifiable(list.whereType<String>()),
        _ => const [],
      },
      rating: json['score'] is num ? json['score'] as num : null,
      ratings: Map.unmodifiable(ratings),
      totalEpisodes: _positiveInt(json['epCount']),
      totalParts: _positiveInt(json['colTotal']),
      airedEpisodes: _positiveInt(json['aired']),
      ongoing: json['ongoing'] is bool ? json['ongoing'] as bool : null,
      seasons: Map.unmodifiable(seasons),
      cast: switch (json['cast']) {
        final List<Object?> list => List.unmodifiable(list.whereType<String>()),
        _ => const [],
      },
    );
  }
}

bool _validScore(num value) => value.isFinite && value > 0 && value <= 10;
int? _positiveInt(Object? value) => value is int && value > 0 ? value : null;
String _string(Object? value) => value is String ? value : '';

Uri? _imageUrl(Object? value) {
  if (value is! String) return null;
  final uri = Uri.tryParse(value);
  if (uri == null || uri.scheme != 'https' || uri.userInfo.isNotEmpty) {
    return null;
  }
  return switch (uri.host) {
    'image.tmdb.org' ||
    'lain.bgm.tv' ||
    'img1.doubanio.com' ||
    'img2.doubanio.com' ||
    'img3.doubanio.com' ||
    'img9.doubanio.com' => uri,
    _ => null,
  };
}

/// Coverage uses episode identities. Duplicate encodes cannot hide a missing
/// episode. [total] and [aired] apply to the same season or collection.
class EpisodeCoverage {
  EpisodeCoverage({
    required Iterable<int> have,
    this.total,
    this.aired,
    this.ongoing = false,
  }) : have = Set.unmodifiable(have.where((episode) => episode > 0));

  final Set<int> have;
  final int? total;
  final int? aired;
  final bool ongoing;

  List<int>? get missing {
    final expected = ongoing ? aired : total;
    if (expected == null || expected <= 0) return null;
    return [
      for (var episode = 1; episode <= expected; episode++)
        if (!have.contains(episode)) episode,
    ];
  }

  String get label {
    final expected = total;
    if (expected == null || expected <= 0) return '已有 ${have.length} 集';
    final count = have.where((episode) => episode <= expected).length;
    final missingEpisodes = missing;
    if (missingEpisodes != null && missingEpisodes.isEmpty) {
      if (ongoing && aired != null) return '更新至 $aired 集 · 全 $expected 集';
      if (!ongoing) return '全 $expected 集';
    }
    return '$count/$expected 集';
  }
}
