import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:window_manager/window_manager.dart';

import 'app_controller.dart';
import 'runtime/windows_http.dart';
import 'ui/gallery.dart';
import 'ui/home.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  useWindowsNetworkSettings();
  if (Platform.isWindows) {
    final window = WindowManager.instance.getCurrent();
    if (window != null) {
      window.title = 'DSH 影视';
      window.titleBarStyle = TitleBarStyle.hidden;
      window.minimumSize = const Size(780, 540).toNative();
      window.setSize(const Size(1200, 790).toNative(), false);
      window.center();
    }
  }
  runApp(DshMovieApp(controller: AppController.create()));
}

class DshMovieApp extends StatelessWidget {
  const DshMovieApp({required this.controller, super.key});
  final Future<AppController> controller;

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'DSH 影视',
    debugShowCheckedModeBanner: false,
    theme: ThemeData.dark(useMaterial3: true).copyWith(
      scaffoldBackgroundColor: canvas,
      colorScheme: ColorScheme.fromSeed(
        seedColor: accent,
        brightness: Brightness.dark,
      ),
      inputDecorationTheme: const InputDecorationTheme(
        border: OutlineInputBorder(),
      ),
    ),
    home: FutureBuilder<AppController>(
      future: controller,
      builder: (context, snapshot) {
        if (snapshot.data case final app?) {
          return Platform.isWindows
              ? DragToResizeArea(child: HomePage(app))
              : HomePage(app);
        }
        return Scaffold(
          body: Center(
            child: snapshot.hasError
                ? Text('无法打开片库\n${snapshot.error}', textAlign: TextAlign.center)
                : const CircularProgressIndicator(),
          ),
        );
      },
    ),
  );
}
