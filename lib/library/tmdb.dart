import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:unorm_dart/unorm_dart.dart' as unicode;

import 'media.dart';

class Tmdb {
  Tmdb(this.key, {http.Client? client}) : client = client ?? http.Client();
  final String key;
  final http.Client client;

  Future<void> test() => _fetch('/3/configuration').then((_) {});

  Future<MediaTitle?> detail(MediaTitle title) async {
    final type = title.kind == MediaKind.movie ? 'movie' : 'tv';
    final result = await _fetch('/3/search/$type', {
      'query': title.title,
      'language': 'zh-CN',
      'include_adult': 'false',
      if (title.year case final year?)
        (type == 'movie' ? 'primary_release_year' : 'first_air_date_year'):
            '$year',
    });
    final raw = result['results'];
    if (raw is! List) return null;
    final current = _name(title.title);
    final candidates = raw.whereType<Map>().where((row) {
      final original = type == 'movie'
          ? row['original_title']
          : row['original_name'];
      final local = type == 'movie' ? row['title'] : row['name'];
      final date = type == 'movie'
          ? row['release_date']
          : row['first_air_date'];
      final year = date is String && date.length >= 4
          ? int.tryParse(date.substring(0, 4))
          : null;
      return row['id'] is int &&
          (title.year == null || year == title.year) &&
          (local is String && _name(local) == current ||
              original is String && _name(original) == current);
    }).toList();
    if (candidates.length != 1) return null;
    final data = await _fetch('/3/$type/${candidates.single['id']}', {
      'language': 'zh-CN',
      'append_to_response': 'credits',
    });
    Uri? image(Object? raw, String size) {
      if (raw is! String || !RegExp(r'^/[a-zA-Z0-9_.-]+$').hasMatch(raw)) {
        return null;
      }
      return Uri.https('image.tmdb.org', '/t/p/$size$raw');
    }

    final score = data['vote_average'];
    final count = data['vote_count'];
    final hasRating =
        score is num && score > 0 && score <= 10 && count is int && count > 0;
    final credits = data['credits'];
    final people = credits is Map ? credits['cast'] : null;
    final singleSeason = type == 'tv' && data['number_of_seasons'] == 1;
    final lastAired = data['last_episode_to_air'];
    final seasons = Map.of(title.seasons);
    final seasonRows = data['seasons'];
    if (type == 'tv' &&
        seasonRows is List &&
        lastAired is Map &&
        lastAired['season_number'] is int &&
        lastAired['episode_number'] is int) {
      final latestSeason = lastAired['season_number'] as int;
      final latestEpisode = lastAired['episode_number'] as int;
      for (final row in seasonRows.whereType<Map>()) {
        final season = row['season_number'];
        final total = row['episode_count'];
        if (season is! int || season <= 0 || total is! int || total <= 0) {
          continue;
        }
        seasons[season] = (
          total: total,
          aired: season < latestSeason
              ? total
              : season == latestSeason
              ? latestEpisode.clamp(0, total)
              : 0,
        );
      }
    }
    return MediaTitle(
      id: title.id,
      title: title.title,
      kind: title.kind,
      year: title.year,
      region: title.region,
      cover: title.cover ?? image(data['poster_path'], 'w342'),
      backdrop: title.backdrop ?? image(data['backdrop_path'], 'w780'),
      overview: title.overview.isNotEmpty
          ? title.overview
          : data['overview']?.toString() ?? '',
      genres: title.genres,
      rating: title.rating,
      ratings: {
        ...title.ratings,
        if (hasRating && !title.ratings.containsKey(RatingSource.tmdb))
          RatingSource.tmdb: score,
      },
      totalEpisodes: singleSeason && data['number_of_episodes'] is int
          ? data['number_of_episodes'] as int
          : title.totalEpisodes,
      totalParts: title.totalParts,
      airedEpisodes:
          singleSeason && lastAired is Map && lastAired['episode_number'] is int
          ? lastAired['episode_number'] as int
          : title.airedEpisodes,
      ongoing: singleSeason ? data['in_production'] == true : title.ongoing,
      seasons: seasons,
      cast: people is List
          ? people
                .whereType<Map>()
                .map((person) => person['name'])
                .whereType<String>()
                .take(12)
                .toList()
          : title.cast,
    );
  }

  Future<Map<String, Object?>> _fetch(
    String path, [
    Map<String, String> query = const {},
  ]) async {
    final legacyKey = RegExp(r'^[a-fA-F0-9]{32}$').hasMatch(key);
    final request = http.Request(
      'GET',
      Uri.https('api.themoviedb.org', path, {
        ...query,
        if (legacyKey) 'api_key': key,
      }),
    )..followRedirects = false;
    if (!legacyKey) request.headers['Authorization'] = 'Bearer $key';
    final response = await client
        .send(request)
        .timeout(const Duration(seconds: 15));
    if (response.statusCode != 200) {
      await response.stream.listen(null).cancel();
      throw StateError('TMDB 请求失败（HTTP ${response.statusCode}）');
    }
    final body = await response.stream.toBytes().timeout(
      const Duration(seconds: 15),
    );
    return jsonDecode(utf8.decode(body)) as Map<String, Object?>;
  }

  void close() => client.close();
}

String _name(String title) =>
    unicode.nfkc(title).toLowerCase().replaceAll(RegExp(r'\s+'), '');
