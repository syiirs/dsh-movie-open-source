import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:window_manager/window_manager.dart';

import '../app_controller.dart';
import '../library/cloud.dart';
import '../library/database.dart';
import '../library/media.dart';
import '../library/pansou.dart';
import '../library/presentation.dart';
import '../library/transfers.dart';
import 'gallery.dart';
import 'library_dialogs.dart';
import 'settings.dart';
import 'update_dialog.dart';

class HomePage extends StatefulWidget {
  const HomePage(this.app, {super.key});
  final AppController app;

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  Timer? _searchTimer;
  MediaKind? _kind;

  void _filter(MediaKind? kind) {
    setState(() => _kind = kind);
    unawaited(app.filterCatalog(kind));
  }

  MediaTitle? _detail;
  List<CloudFile> _detailFiles = [];
  bool _fullscreen = false;
  bool _hoverControls = false;
  bool _checkingUpdates = false;
  ListenerId? _windowListener;
  AppController get app => widget.app;

  @override
  void initState() {
    super.initState();
    if (app.catalogCount == 0) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) unawaited(app.refreshCatalog());
      });
    }
    if (Platform.isWindows) {
      _windowListener = _window?.addListener((event) {
        if (event is WindowCloseRequestedEvent) app.stopComponents();
      });
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) unawaited(_checkUpdates(manual: false));
      });
    }
  }

  Future<void> _checkUpdates({required bool manual}) async {
    if (_checkingUpdates) return;
    _checkingUpdates = true;
    try {
      final release = await app.releases.check();
      if (!mounted) return;
      if (release == null) {
        if (manual) showMessage(context, '当前已是最新版本');
        return;
      }
      final installed = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (_) => UpdateDialog(app, release),
      );
      if (installed == true && mounted) _window?.close();
    } on Object catch (error) {
      if (manual && mounted) showMessage(context, '检查更新失败 · $error');
    } finally {
      _checkingUpdates = false;
    }
  }

  @override
  void dispose() {
    _searchTimer?.cancel();
    if (_windowListener case final listener?) _window?.removeListener(listener);
    app.dispose();
    super.dispose();
  }

  void _open(MediaTitle title, List<CloudFile> files) {
    setState(() {
      _detail = title;
      _detailFiles = files.isNotEmpty
          ? files
          : app.files.where((file) => app.match(file)?.id == title.id).toList();
    });
    unawaited(app.enrich(title));
  }

  Future<void> _resume(HistoryEntry record) async {
    final file = app.files
        .where(
          (file) =>
              file.provider == record.provider && file.path == record.path,
        )
        .firstOrNull;
    if (file == null) {
      if (mounted) showMessage(context, '文件已不在当前片库');
      return;
    }
    final scoped = app.files
        .where(
          (other) =>
              other.provider == file.provider && other.group == file.group,
        )
        .toList();
    final title =
        app.match(file) ??
        MediaTitle(
          id: file.group,
          title: file.title,
          kind: file.episode == null ? MediaKind.movie : MediaKind.series,
        );
    final queue = title.kind == MediaKind.movie
        ? [file]
        : playGroups(
            title,
            scoped,
          ).firstWhere((part) => part.files.contains(file)).queue.toList();
    final index = queue.indexWhere(
      (entry) =>
          file == entry ||
          (file.episode != null && file.episode == entry.episode),
    );
    if (index >= 0) queue[index] = file;
    try {
      await app.play(queue, index);
    } on Object catch (error) {
      if (mounted) showMessage(context, error);
    }
  }

  Window? get _window =>
      Platform.isWindows ? WindowManager.instance.getCurrent() : null;

  void _maximise() {
    final window = _window;
    if (window == null) return;
    if (window.isMaximized) {
      window.restore();
    } else {
      window.maximize();
    }
  }

  void _fullscreenTo(bool value) {
    final window = _window;
    if (window == null) return;
    window.isFullScreen = value;
    setState(() => _fullscreen = window.isFullScreen);
  }

  @override
  Widget build(BuildContext context) => CallbackShortcuts(
    bindings: {
      const SingleActivator(LogicalKeyboardKey.f11): () =>
          _fullscreenTo(!_fullscreen),
      const SingleActivator(LogicalKeyboardKey.escape): () {
        if (_fullscreen) {
          _fullscreenTo(false);
        } else if (_detail != null) {
          setState(() => _detail = null);
        }
      },
    },
    child: Focus(
      autofocus: true,
      child: Scaffold(
        body: ListenableBuilder(
          listenable: app,
          builder: (context, _) {
            final compact = MediaQuery.sizeOf(context).width < 860;
            return Row(
              children: [
                _sidebar(compact),
                Expanded(
                  child: Stack(
                    children: [
                      Positioned.fill(
                        child: _detail != null
                            ? _DetailPage(
                                key: ValueKey(_detail!.id),
                                title: _detail!,
                                files: _detailFiles,
                                app: app,
                                onBack: () => setState(() => _detail = null),
                              )
                            : app.page == LibraryPage.settings
                            ? SettingsPage(
                                app,
                                onCheckUpdates: () =>
                                    _checkUpdates(manual: true),
                              )
                            : _library(),
                      ),
                      if (Platform.isWindows && !_fullscreen)
                        Positioned(
                          top: 0,
                          left: 0,
                          right: 175,
                          child: const DragToMoveArea(
                            child: SizedBox(height: 32),
                          ),
                        ),
                      Positioned(
                        top: 0,
                        right: 0,
                        child: MouseRegion(
                          onEnter: (_) => setState(() => _hoverControls = true),
                          onExit: (_) => setState(() => _hoverControls = false),
                          child: Padding(
                            padding: const EdgeInsets.fromLTRB(8, 9, 12, 8),
                            child: IgnorePointer(
                              ignoring: _fullscreen && !_hoverControls,
                              child: AnimatedOpacity(
                                duration: const Duration(milliseconds: 150),
                                opacity: !_fullscreen || _hoverControls ? 1 : 0,
                                child: _controls(),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            );
          },
        ),
      ),
    ),
  );

  Widget _controls() => Material(
    color: const Color(0xe5242633),
    borderRadius: BorderRadius.circular(30),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        IconButton(
          tooltip: '刷新当前页面',
          onPressed: app.refreshPage,
          icon: const Icon(Icons.refresh, size: 18),
        ),
        if (Platform.isWindows) ...[
          IconButton(
            tooltip: '最小化',
            onPressed: () => _window?.minimize(),
            icon: const Icon(Icons.remove, size: 18),
          ),
          MaximizeButtonArea(
            child: IconButton(
              tooltip: _fullscreen ? '退出全屏' : '最大化或还原',
              onPressed: _fullscreen ? () => _fullscreenTo(false) : _maximise,
              icon: const Icon(Icons.crop_square, size: 17),
            ),
          ),
          IconButton(
            tooltip: '关闭',
            onPressed: () => _window?.close(),
            icon: const Icon(Icons.close, size: 18),
          ),
        ],
      ],
    ),
  );

  Widget _sidebar(bool compact) {
    const destinations = {
      LibraryPage.drive: Icons.video_library_outlined,
      LibraryPage.catalog: Icons.language,
      LibraryPage.recent: Icons.history_toggle_off,
      LibraryPage.history: Icons.history,
      LibraryPage.settings: Icons.settings_outlined,
    };
    void go(LibraryPage page) {
      setState(() => _detail = null);
      app.changePage(page);
    }

    Widget tile(LibraryPage page) => Tooltip(
      message: compact ? page.label : '',
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 3),
        child: ListTile(
          dense: true,
          minLeadingWidth: 0,
          contentPadding: EdgeInsets.symmetric(horizontal: compact ? 10 : 12),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(9)),
          selectedTileColor: const Color(0xff302943),
          selectedColor: accent,
          selected: app.page == page,
          leading: Icon(destinations[page], size: 19),
          title: compact ? null : Text(page.label),
          onTap: () => go(page),
        ),
      ),
    );
    return SizedBox(
      width: compact ? 62 : 172,
      child: ColoredBox(
        color: const Color(0xff151720),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(10, 24, 10, 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                mainAxisAlignment: compact
                    ? MainAxisAlignment.center
                    : MainAxisAlignment.start,
                children: [
                  const Icon(Icons.play_circle_fill, color: accent, size: 28),
                  if (!compact)
                    const Padding(
                      padding: EdgeInsets.only(left: 8),
                      child: Text(
                        'DSH 影视',
                        style: TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                ],
              ),
              const SizedBox(height: 20),
              for (final page in destinations.keys.where(
                (page) => page != LibraryPage.settings,
              ))
                tile(page),
              const Spacer(),
              Tooltip(
                message: app.openList.running
                    ? 'OpenList 已就绪'
                    : app.listError != null
                    ? 'OpenList 连接异常'
                    : app.listStarting
                    ? 'OpenList 启动中'
                    : 'OpenList 待启动',
                child: InkWell(
                  onTap: () => go(LibraryPage.settings),
                  borderRadius: BorderRadius.circular(10),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 11,
                    ),
                    child: Row(
                      mainAxisAlignment: compact
                          ? MainAxisAlignment.center
                          : MainAxisAlignment.start,
                      children: [
                        Icon(
                          Icons.circle,
                          size: 8,
                          color: app.openList.running
                              ? const Color(0xff64d6a6)
                              : app.listError != null
                              ? Colors.redAccent
                              : app.listStarting
                              ? Colors.amber
                              : muted,
                        ),
                        if (!compact)
                          Flexible(
                            child: Padding(
                              padding: const EdgeInsets.only(left: 8),
                              child: Text(
                                app.openList.running
                                    ? 'OpenList 已就绪'
                                    : app.listError != null
                                    ? 'OpenList 连接异常'
                                    : app.listStarting
                                    ? 'OpenList 启动中'
                                    : 'OpenList 待启动',
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  color: muted,
                                  fontSize: 11,
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
              ),
              const Divider(height: 1),
              tile(LibraryPage.settings),
            ],
          ),
        ),
      ),
    );
  }

  List<(MediaTitle, List<CloudFile>)> _driveItems() {
    final byTitle = <String, List<CloudFile>>{};
    final query = app.query.trim().toLowerCase();
    for (final file in app.files) {
      final title = app.match(file);
      if (!file.title.toLowerCase().contains(query) &&
          title?.title.toLowerCase().contains(query) != true) {
        continue;
      }
      final key = title == null
          ? '${file.provider.name}:${file.group}'
          : title.id;
      byTitle.putIfAbsent(key, () => []).add(file);
    }
    return [
      for (final (key, files) in byTitle.entries.map(
        (entry) => (entry.key, entry.value),
      ))
        (
          app.match(files.first) ??
              MediaTitle(
                id: key,
                title: files.first.title,
                kind: files.any((file) => file.episode != null)
                    ? MediaKind.series
                    : MediaKind.movie,
              ),
          files,
        ),
    ];
  }

  Widget _library() {
    final catalog = app.page == LibraryPage.catalog;
    final history = app.page == LibraryPage.history;
    final original = catalog
        ? [for (final item in app.titles) (app.present(item), <CloudFile>[])]
        : history
        ? <(MediaTitle, List<CloudFile>)>[]
        : app.page == LibraryPage.recent
        ? _driveItems().take(40).toList()
        : _driveItems();
    final items = _kind == null || history || catalog
        ? original
        : original.where((entry) => entry.$1.kind == _kind).toList();
    final spotlight = items
        .where((item) => item.$1.backdrop != null)
        .take(7)
        .toList();
    final showSpotlight =
        app.query.isEmpty &&
        spotlight.isNotEmpty &&
        (app.page == LibraryPage.drive || app.page == LibraryPage.catalog);
    final busy = catalog ? app.catalogBusy : app.libraryBusy;
    return NotificationListener<ScrollEndNotification>(
      onNotification: (notification) {
        if (catalog && notification.metrics.extentAfter < 600) {
          unawaited(app.loadMoreCatalog());
        }
        return false;
      },
      child: CustomScrollView(
        key: PageStorageKey(app.page),
        slivers: [
          if (showSpotlight)
            SliverToBoxAdapter(
              child: Spotlight(
                items: spotlight.map((item) => item.$1).toList(),
                onOpen: (title) => _open(
                  title,
                  spotlight.firstWhere((item) => item.$1.id == title.id).$2,
                ),
              ),
            )
          else
            const SliverToBoxAdapter(child: SizedBox(height: 53)),
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(24, 14, 24, 16),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      app.page.label,
                      style: const TextStyle(
                        fontSize: 24,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  if (!history)
                    Flexible(
                      child: TextField(
                        key: const PageStorageKey('library_search'),
                        onChanged: (text) {
                          _searchTimer?.cancel();
                          _searchTimer = Timer(
                            const Duration(milliseconds: 180),
                            () => app.search(text),
                          );
                        },
                        decoration: const InputDecoration(
                          isDense: true,
                          hintText: '搜索片名',
                          prefixIcon: Icon(Icons.search, size: 18),
                        ),
                      ),
                    ),
                  if (!history) const SizedBox(width: 8),
                  if (!history)
                    PopupMenuButton<MediaKind?>(
                      tooltip: _kind?.label ?? '按影片类型筛选',
                      icon: Icon(
                        Icons.tune,
                        color: _kind == null ? muted : accent,
                      ),
                      onSelected: _filter,
                      itemBuilder: (_) => [
                        PopupMenuItem<MediaKind?>(
                          onTap: () => _filter(null),
                          child: const Text('全部类型'),
                        ),
                        for (final kind in MediaKind.values)
                          PopupMenuItem<MediaKind?>(
                            value: kind,
                            child: Text(kind.label),
                          ),
                      ],
                    ),
                ],
              ),
            ),
          ),
          if (busy)
            const SliverToBoxAdapter(
              child: LinearProgressIndicator(minHeight: 2),
            ),
          if (catalog && app.catalogError != null)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text(app.catalogError!),
              ),
            ),
          if (history)
            SliverList.builder(
              itemCount: app.history.isEmpty ? 1 : app.history.length,
              itemBuilder: (_, index) {
                final record = app.history.isEmpty ? null : app.history[index];
                return ListTile(
                  leading: const Icon(Icons.history),
                  title: Text(record?.title ?? '暂无播放历史'),
                  subtitle: record == null
                      ? null
                      : Text(
                          '${record.provider.label} · 上次观看 ${(record.seconds / 60).floor()} 分钟',
                        ),
                  trailing: record == null
                      ? null
                      : IconButton(
                          onPressed: () => _resume(record),
                          tooltip: '继续播放',
                          icon: const Icon(Icons.play_arrow),
                        ),
                );
              },
            )
          else if (items.isEmpty && !busy)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Card(
                  color: panel,
                  child: Padding(
                    padding: const EdgeInsets.all(26),
                    child: Column(
                      children: [
                        Text(
                          app.query.isNotEmpty
                              ? '没有匹配的影片'
                              : catalog
                              ? '全网目录尚未加载'
                              : '网盘片库暂无资源',
                        ),
                        if (app.query.isEmpty) ...[
                          const SizedBox(height: 12),
                          FilledButton(
                            onPressed: catalog
                                ? app.refreshCatalog
                                : app.folders.isEmpty
                                ? () => app.changePage(LibraryPage.settings)
                                : app.refreshPage,
                            child: Text(
                              !catalog && app.folders.isEmpty ? '连接网盘' : '加载资源',
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            )
          else
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
              sliver: SliverGrid.builder(
                gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
                  maxCrossAxisExtent: 198,
                  mainAxisSpacing: 12,
                  crossAxisSpacing: 12,
                  childAspectRatio: .68,
                ),
                itemCount: items.length,
                itemBuilder: (_, index) {
                  final (title, files) = items[index];
                  return FilmCard(
                    title,
                    extra: collectionLabel(title, files),
                    onTap: () => _open(title, files),
                  );
                },
              ),
            ),
        ],
      ),
    );
  }
}

class _DetailPage extends StatefulWidget {
  const _DetailPage({
    required this.title,
    required this.files,
    required this.app,
    required this.onBack,
    super.key,
  });
  final MediaTitle title;
  final List<CloudFile> files;
  final AppController app;
  final VoidCallback onBack;

  @override
  State<_DetailPage> createState() => _DetailPageState();
}

class _DetailPageState extends State<_DetailPage> {
  int part = 0;
  MediaTitle? _changedTitle;
  MediaTitle get title => widget.app.present(_changedTitle ?? widget.title);
  List<CloudFile> get files {
    final linked = widget.app.files
        .where((file) => widget.app.match(file)?.id == title.id)
        .toList();
    return linked.isNotEmpty ? linked : widget.files;
  }

  Future<void> _play(List<CloudFile> list, int index, String scope) async {
    try {
      final movie = title.kind == MediaKind.movie;
      await widget.app.play(
        movie ? [list[index]] : list,
        movie ? 0 : index,
        rife: await widget.app.partRife(scope),
      );
    } on Object catch (error) {
      if (mounted) showMessage(context, error);
    }
  }

  Future<void> _transfer({String source = '', MissingEpisodes? missing}) async {
    final result = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (_) =>
          TransferDialog(widget.app, title, source: source, missing: missing),
    );
    if (result == true && mounted) {
      setState(() {});
      showMessage(context, '资源已入库');
    }
  }

  Future<void> _match() async {
    final result = await showDialog<MediaTitle>(
      context: context,
      builder: (_) => MatchDialog(widget.app, files),
    );
    if (result != null && mounted) {
      setState(() {
        _changedTitle = result;
        part = 0;
      });
    }
  }

  Future<void> _findSources({MissingEpisodes? missing}) async {
    final config = await widget.app.database.preference('pansou.url');
    final token = await widget.app.secrets.read(key: 'pansou_token');
    if (!mounted) return;
    if (config == null) {
      showMessage(context, '请先在设置里连接 PanSou 服务');
      return;
    }
    final result = PanSou(Uri.parse(config), token: token).search(title.title);
    final selected = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(
          missing == null
              ? '${title.title} · 搜源'
              : '第 ${missing.season} 季缺少第 ${missing.episodes.take(12).join('、')}${missing.episodes.length > 12 ? '…' : ''} 集',
        ),
        content: SizedBox(
          width: 560,
          height: 340,
          child: FutureBuilder<List<ResourceLink>>(
            future: result,
            builder: (context, snapshot) {
              if (snapshot.hasError) return Text('${snapshot.error}');
              final links = snapshot.data;
              if (links == null) {
                return const Center(child: CircularProgressIndicator());
              }
              if (links.isEmpty) return const Center(child: Text('没有找到候选资源'));
              return ListView.builder(
                itemCount: links.length,
                itemBuilder: (context, index) {
                  final link = links[index];
                  return ListTile(
                    title: Text(link.note.isEmpty ? link.url.host : link.note),
                    subtitle: Text(link.url.host),
                    trailing: IconButton(
                      tooltip: '复制分享链接',
                      icon: const Icon(Icons.copy),
                      onPressed: () async {
                        await Clipboard.setData(
                          ClipboardData(text: link.url.toString()),
                        );
                        if (context.mounted) showMessage(context, '分享链接已复制');
                      },
                    ),
                    onTap: () => Navigator.pop(context, link.url.toString()),
                  );
                },
              );
            },
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('关闭'),
          ),
        ],
      ),
    );
    if (selected != null && mounted) {
      await _transfer(source: selected, missing: missing);
    }
  }

  @override
  Widget build(BuildContext context) {
    final parts = playGroups(title, files);
    final selectedIndex = parts.isEmpty ? 0 : part.clamp(0, parts.length - 1);
    final current = parts.elementAtOrNull(selectedIndex);
    final list = current?.queue ?? const <CloudFile>[];
    final scope = '${title.id}:${current?.label ?? ''}';
    final coverage = seasonCoverage(title, current);
    final missing = coverage?.missing;
    return Stack(
      children: [
        if (title.backdrop != null)
          Positioned(
            top: 0,
            left: 0,
            right: 0,
            height: 340,
            child: Stack(
              fit: StackFit.expand,
              children: [
                FilmImage(title.backdrop, width: 1280),
                const DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [Color(0x770f1118), canvas],
                    ),
                  ),
                ),
              ],
            ),
          ),
        ListView(
          padding: const EdgeInsets.fromLTRB(28, 58, 28, 28),
          children: [
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: widget.onBack,
                icon: const Icon(Icons.arrow_back, size: 18),
                label: const Text('返回'),
              ),
            ),
            const SizedBox(height: 12),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(10),
                  child: SizedBox(
                    width: 130,
                    height: 195,
                    child: FilmImage(title.cover ?? title.backdrop),
                  ),
                ),
                const SizedBox(width: 22),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title.title,
                        style: const TextStyle(
                          fontSize: 29,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      Text(
                        [
                          title.kind.label,
                          if (title.year case final year?) '$year',
                          ...title.genres.take(3),
                        ].join(' · '),
                      ),
                      const SizedBox(height: 12),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          for (final rating in title.ratingCards)
                            RatingTile(rating),
                        ],
                      ),
                      const SizedBox(height: 12),
                      Wrap(
                        spacing: 8,
                        children: [
                          if (list.isNotEmpty)
                            FilledButton.icon(
                              onPressed: () => _play(list, 0, scope),
                              icon: const Icon(Icons.play_arrow),
                              label: const Text('播放'),
                            ),
                          OutlinedButton.icon(
                            onPressed: () => _findSources(),
                            icon: const Icon(Icons.search),
                            label: const Text('搜源'),
                          ),
                          if (missing != null && missing.isNotEmpty)
                            TextButton(
                              onPressed: () => _findSources(
                                missing: MissingEpisodes(
                                  current!.number!,
                                  missing,
                                ),
                              ),
                              child: const Text('一键补全'),
                            ),
                          TextButton(
                            onPressed: () => _transfer(),
                            child: const Text('粘贴链接'),
                          ),
                          if (files.isNotEmpty)
                            TextButton(
                              onPressed: _match,
                              child: const Text('匹配影片'),
                            ),
                          if (list.isNotEmpty)
                            FutureBuilder<bool>(
                              future: widget.app.partRife(scope),
                              builder: (context, result) => FilterChip(
                                label: const Text('补帧'),
                                selected: result.data ?? false,
                                onSelected: result.hasData
                                    ? (enabled) async {
                                        await widget.app.setPartRife(
                                          scope,
                                          enabled,
                                        );
                                        if (mounted) setState(() {});
                                      }
                                    : null,
                              ),
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ),
            if (parts.length > 1)
              Padding(
                padding: const EdgeInsets.only(top: 22),
                child: Wrap(
                  spacing: 8,
                  children: [
                    for (final (index, group) in parts.indexed)
                      ChoiceChip(
                        label: Text(group.label),
                        selected: selectedIndex == index,
                        onSelected: (_) => setState(() => part = index),
                      ),
                  ],
                ),
              ),
            if (coverage != null)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(
                  '${current!.label} · ${coverage.label}',
                  style: const TextStyle(color: muted),
                ),
              ),
            if (list.isNotEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 18),
                child: Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final (index, file) in list.indexed)
                      OutlinedButton(
                        onPressed: () => _play(list, index, scope),
                        child: Text(
                          title.kind == MediaKind.movie || file.episode == null
                              ? file.name
                              : '第 ${file.episode} 集',
                        ),
                      ),
                  ],
                ),
              ),
            if (title.overview.isNotEmpty) ...[
              const SizedBox(height: 18),
              const Text(
                '简介',
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 8),
              Text(
                title.overview,
                style: const TextStyle(color: muted, height: 1.6),
              ),
            ],
            if (title.cast.isNotEmpty) ...[
              const SizedBox(height: 18),
              const Text(
                '演职员',
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 8),
              Text(
                title.cast.join(' · '),
                style: const TextStyle(color: muted, height: 1.6),
              ),
            ],
          ],
        ),
      ],
    );
  }
}
