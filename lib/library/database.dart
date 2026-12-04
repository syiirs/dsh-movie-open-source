import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:drift/drift.dart';
import 'package:drift/native.dart';
import 'package:path/path.dart' as p;

import 'cloud.dart';
import 'cloud_metadata.dart';
import 'media.dart';

class HistoryEntry {
  const HistoryEntry(this.provider, this.path, this.title, this.seconds);
  final CloudProvider provider;
  final String path;
  final String title;
  final double seconds;
}

class LibraryDatabase extends GeneratedDatabase {
  LibraryDatabase(super.executor);

  factory LibraryDatabase.open(Directory data) {
    return LibraryDatabase(
      NativeDatabase.createInBackground(
        File(p.join(data.path, 'library.sqlite')),
      ),
    );
  }

  @override
  int get schemaVersion => 2;

  @override
  Iterable<TableInfo> get allTables => const [];

  @override
  MigrationStrategy get migration => MigrationStrategy(
    onCreate: (_) async {
      await customStatement('''
      CREATE TABLE catalog (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL COLLATE NOCASE,
        rank INTEGER NOT NULL,
        payload TEXT NOT NULL
      )
    ''');
      await customStatement('CREATE INDEX catalog_title ON catalog(title)');
      await customStatement('CREATE INDEX catalog_rank ON catalog(rank)');
      await customStatement('''
      CREATE TABLE preferences (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    ''');
      await customStatement('''
      CREATE TABLE cloud_files (
        provider TEXT NOT NULL,
        path TEXT NOT NULL,
        title TEXT NOT NULL,
        group_path TEXT NOT NULL,
        season INTEGER,
        episode INTEGER,
        added INTEGER NOT NULL,
        PRIMARY KEY (provider, path)
      )
    ''');
      await customStatement('''
      CREATE TABLE playback_history (
        provider TEXT NOT NULL,
        path TEXT NOT NULL,
        title TEXT NOT NULL,
        seconds REAL NOT NULL,
        updated INTEGER NOT NULL,
        PRIMARY KEY (provider, path)
      )
    ''');
      await _createBindings();
    },
    onUpgrade: (_, from, to) async {
      if (from < 2) await _createBindings();
    },
  );

  Future<void> _createBindings() => customStatement('''
    CREATE TABLE title_bindings (
      provider TEXT NOT NULL,
      group_path TEXT NOT NULL,
      catalog_id TEXT NOT NULL,
      PRIMARY KEY (provider, group_path)
    )
  ''');

  Future<String?> preference(String key) async {
    final row = await customSelect(
      'SELECT value FROM preferences WHERE key = ?',
      variables: [Variable(key)],
    ).getSingleOrNull();
    return row?.read<String>('value');
  }

  Future<void> setPreference(String key, String value) => customStatement(
    'INSERT INTO preferences VALUES (?, ?) '
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );

  Future<void> clearPreference(String key) =>
      customStatement('DELETE FROM preferences WHERE key = ?', [key]);

  Future<void> replaceCatalog(List<MediaTitle> titles, String revision) =>
      transaction(() async {
        await customStatement('DELETE FROM catalog');
        await batch((batch) {
          for (final (rank, title) in titles.indexed) {
            batch.customStatement('INSERT INTO catalog VALUES (?, ?, ?, ?)', [
              title.id,
              title.title,
              rank,
              jsonEncode(title.toJson()),
            ]);
          }
        });
        await setPreference('catalogRevision', revision);
      });

  Future<int> catalogCount() async {
    final row = await customSelect('SELECT count(*) AS total FROM catalog')
        .getSingle();
    return row.read<int>('total');
  }

  Future<List<MediaTitle>> catalog({
    String search = '',
    int offset = 0,
    int limit = 80,
    MediaKind? kind,
  }) async {
    final rows = await customSelect(
      'SELECT payload FROM catalog WHERE instr(lower(title), lower(?)) > 0 '
      '${kind == null ? '' : "AND json_extract(payload, '\$.kind') = ? "}'
      "${search.trim().isEmpty ? "ORDER BY (json_extract(payload, '\$.cover') IS NULL AND json_extract(payload, '\$.backdrop') IS NULL), rank " : 'ORDER BY rank '}"
      'LIMIT ? OFFSET ?',
      variables: [
        Variable(search.trim()),
        if (kind != null) Variable(kind.label),
        Variable(limit),
        Variable(offset),
      ],
    ).get();
    return [
      for (final row in rows)
        MediaTitle.fromJson(
          jsonDecode(row.read<String>('payload')) as Map<String, Object?>,
        ),
    ];
  }

  Future<void> replaceDrive(
    CloudProvider provider,
    List<CloudFile> files, {
    String? directory,
  }) => transaction(() async {
    final existing = await cloudFiles(provider: provider);
    final addedByPath = {for (final file in existing) file.path: file.added};
    final now = DateTime.now().millisecondsSinceEpoch;
    await customStatement('DELETE FROM cloud_files WHERE provider = ?', [
      provider.name,
    ]);
    await batch((batch) {
      for (final file in files) {
        batch.customStatement(
          'INSERT INTO cloud_files VALUES (?, ?, ?, ?, ?, ?, ?)',
          [
            provider.name,
            file.path,
            file.title,
            file.group,
            file.season,
            file.episode,
            addedByPath[file.path] ?? now,
          ],
        );
      }
    });
    if (directory != null) {
      await setPreference('directory.${provider.name}', directory);
    }
  });

  Future<List<CloudFile>> cloudFiles({CloudProvider? provider}) async {
    final rows = await customSelect(
      'SELECT * FROM cloud_files '
      '${provider == null ? '' : 'WHERE provider = ? '}'
      'ORDER BY added DESC, title, season, episode, path',
      variables: [if (provider != null) Variable(provider.name)],
    ).get();
    return [
      for (final row in rows)
        CloudFile(
          provider: CloudProvider.values.byName(row.read<String>('provider')),
          path: row.read<String>('path'),
          title: row.read<String>('title'),
          group: row.read<String>('group_path'),
          season: row.readNullable<int>('season'),
          episode: row.readNullable<int>('episode'),
          added: row.read<int>('added'),
        ),
    ];
  }

  Future<Map<(CloudProvider, String), MediaTitle>> inferredCloudMatches(
    List<CloudFile> files,
  ) async {
    if (files.isEmpty) return {};
    final rows = await customSelect(
      "SELECT id, title, json_extract(payload, '\$.year') AS year, "
      "json_extract(payload, '\$.kind') AS kind FROM catalog",
    ).get();
    final names = [
      for (final row in rows)
        CatalogCandidate(
          row.read<String>('id'),
          row.read<String>('title'),
          row.readNullable<int>('year'),
          MediaKind.parse(row.readNullable<String>('kind')),
        ),
    ];
    final matched = await Isolate.run(
      () => CloudTitleMatcher(names).match(files),
    );
    final ids = matched.values.toSet().toList();
    final titles = <String, MediaTitle>{};
    for (var offset = 0; offset < ids.length; offset += 400) {
      final page = ids.skip(offset).take(400).toList();
      final results = await customSelect(
        'SELECT id, payload FROM catalog WHERE id IN (${List.filled(page.length, '?').join(',')})',
        variables: page.map(Variable<String>.new).toList(),
      ).get();
      for (final row in results) {
        titles[row.read<String>('id')] = MediaTitle.fromJson(
          jsonDecode(row.read<String>('payload')) as Map<String, Object?>,
        );
      }
    }
    return {
      for (final entry in matched.entries) entry.key: ?titles[entry.value],
    };
  }

  Future<Map<(CloudProvider, String), MediaTitle>> manualCloudMatches() async {
    final rows = await customSelect(
      'SELECT provider, group_path, payload FROM title_bindings '
      'INNER JOIN catalog ON title_bindings.catalog_id = catalog.id',
    ).get();
    return {
      for (final row in rows)
        (
          CloudProvider.values.byName(row.read<String>('provider')),
          row.read<String>('group_path'),
        ): MediaTitle.fromJson(
          jsonDecode(row.read<String>('payload')) as Map<String, Object?>,
        ),
    };
  }

  Future<void> bindCloudRecords(List<CloudFile> files, String catalogId) =>
      batch((batch) {
        for (final (provider, group)
            in files.map((file) => (file.provider, file.group)).toSet()) {
          batch.customStatement(
            'INSERT INTO title_bindings VALUES (?, ?, ?) '
            'ON CONFLICT(provider, group_path) DO UPDATE SET catalog_id = excluded.catalog_id',
            [provider.name, group, catalogId],
          );
        }
      });

  Future<void> remember(CloudFile file, double seconds) => customStatement(
    'INSERT INTO playback_history VALUES (?, ?, ?, ?, ?) '
    'ON CONFLICT(provider, path) DO UPDATE SET title = excluded.title, '
    'seconds = excluded.seconds, updated = excluded.updated',
    [
      file.provider.name,
      file.path,
      file.title,
      seconds,
      DateTime.now().millisecondsSinceEpoch,
    ],
  );

  Future<double?> resumeAt(CloudFile file) async {
    final row = await customSelect(
      'SELECT seconds FROM playback_history WHERE provider = ? AND path = ?',
      variables: [Variable(file.provider.name), Variable(file.path)],
    ).getSingleOrNull();
    return row?.read<double>('seconds');
  }

  Future<List<HistoryEntry>> watchHistory() async {
    final rows = await customSelect(
      'SELECT provider, path, title, seconds FROM playback_history ORDER BY updated DESC LIMIT 120',
    ).get();
    return rows
        .map(
          (row) => HistoryEntry(
            CloudProvider.values.byName(row.read<String>('provider')),
            row.read<String>('path'),
            row.read<String>('title'),
            row.read<double>('seconds'),
          ),
        )
        .toList();
  }
}
