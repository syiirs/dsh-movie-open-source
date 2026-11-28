import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:material_ui/material_ui.dart';
import 'package:media_kit/media_kit.dart';

import 'client.dart';
import 'library_page.dart';
import 'remote_page.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  MediaKit.ensureInitialized();
  runApp(const DshCompanion());
}

class DshCompanion extends StatelessWidget {
  const DshCompanion({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'DSH 影视',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xff9a80ff),
          brightness: Brightness.dark,
          surface: const Color(0xff16171d),
        ),
        scaffoldBackgroundColor: const Color(0xff121318),
      ),
      home: const CompanionHome(),
    );
  }
}

class CompanionHome extends StatefulWidget {
  const CompanionHome({super.key});
  @override
  State<CompanionHome> createState() => _CompanionHomeState();
}

class _CompanionHomeState extends State<CompanionHome> {
  static const storage = FlutterSecureStorage();
  final address = TextEditingController();
  final code = TextEditingController();
  CompanionClient? client;
  bool loading = true;
  String? error;
  int tab = 0;

  @override
  void initState() {
    super.initState();
    unawaited(restore());
  }

  Future<void> restore() async {
    try {
      final saved = await storage.read(key: 'dsh-address');
      final token = await storage.read(key: 'dsh-token');
      if (!mounted || saved == null || token == null) return;
      address.text = saved;
      client = CompanionClient(CompanionClient.parseAddress(saved), token);
    } catch (_) {
      if (mounted) client = null;
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> connect() async {
    if (loading) return;
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final session = await CompanionClient.pair(address.text, code.text);
      await storage.write(key: 'dsh-address', value: session.base.toString());
      await storage.write(key: 'dsh-token', value: session.token);
      if (mounted) setState(() => client = session);
    } catch (exception) {
      if (mounted) setState(() => error = exception.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> forget() async {
    try {
      await storage.delete(key: 'dsh-token');
    } finally {
      if (mounted) {
        setState(() {
          client = null;
          tab = 0;
          code.clear();
        });
      }
    }
  }

  @override
  void dispose() {
    address.dispose();
    code.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final session = client;
    return Scaffold(
      appBar: AppBar(
        title: Text(
          session == null
              ? 'DSH 影视'
              : tab == 0
              ? '片库'
              : '电脑遥控器',
        ),
        actions: [
          if (session != null)
            IconButton(
              tooltip: '更换连接',
              onPressed: forget,
              icon: const Icon(Icons.link_off_rounded),
            ),
        ],
      ),
      body: session != null
          ? IndexedStack(
              index: tab,
              children: [
                LibraryPage(
                  client: session,
                  onRemotePlay: () => setState(() => tab = 1),
                ),
                RemotePage(client: session, visible: tab == 1),
              ],
            )
          : SafeArea(
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 480),
                  child: ListView(
                    shrinkWrap: true,
                    padding: const EdgeInsets.all(24),
                    children: [
                      Icon(
                        Icons.desktop_windows_outlined,
                        size: 38,
                        color: Theme.of(context).colorScheme.primary,
                      ),
                      const SizedBox(height: 20),
                      Text(
                        '连接电脑',
                        style: Theme.of(context).textTheme.headlineSmall,
                      ),
                      const SizedBox(height: 8),
                      const Text('在电脑设置里开启「手机遥控与播放」，然后输入电脑地址和配对码。'),
                      const SizedBox(height: 20),
                      TextField(
                        controller: address,
                        keyboardType: TextInputType.url,
                        decoration: const InputDecoration(
                          labelText: '电脑地址',
                          hintText: '192.168.1.10:5389',
                          border: OutlineInputBorder(),
                        ),
                      ),
                      const SizedBox(height: 12),
                      TextField(
                        controller: code,
                        keyboardType: TextInputType.number,
                        inputFormatters: [
                          FilteringTextInputFormatter.digitsOnly,
                          LengthLimitingTextInputFormatter(6),
                        ],
                        decoration: const InputDecoration(
                          labelText: '六位配对码',
                          border: OutlineInputBorder(),
                        ),
                        onSubmitted: (_) => connect(),
                      ),
                      if (error != null) ...[
                        const SizedBox(height: 8),
                        Text(
                          error!,
                          style: TextStyle(
                            color: Theme.of(context).colorScheme.error,
                          ),
                        ),
                      ],
                      const SizedBox(height: 14),
                      FilledButton(
                        onPressed: loading ? null : connect,
                        child: Text(loading ? '连接中…' : '配对连接'),
                      ),
                    ],
                  ),
                ),
              ),
            ),
      bottomNavigationBar: session == null
          ? null
          : NavigationBar(
              selectedIndex: tab,
              onDestinationSelected: (value) => setState(() => tab = value),
              destinations: const [
                NavigationDestination(
                  icon: Icon(Icons.video_library_outlined),
                  label: '片库',
                ),
                NavigationDestination(
                  icon: Icon(Icons.settings_remote_rounded),
                  label: '遥控器',
                ),
              ],
            ),
    );
  }
}
