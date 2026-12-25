// CloudCLI's hosting entry point. The DSH Go widgets are compiled from upstream.
import 'dart:convert';
import 'dart:js_interop';

import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/ui/chat/dsh_ui/dsh_ui_block.dart';
import 'package:dsh_app/ui/chat/dsh_ui/dsh_ui_reply.dart';
import 'package:dsh_app/ui/chat/dsh_ui/dsh_ui_plugin.dart';
import 'package:dsh_app/ui/chat/dsh_ui/dsh_ui_model.dart' show fenceBareDshUiViews;
import 'package:dsh_app/ui/chat/dsh_ui/dsh_ui_scope.dart';
import 'package:dsh_app/ui/plugins/view/plugin_view.dart';
import 'package:dsh_app/ui/theme/theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

@JS('cloudcliDshSubscribe')
external void subscribe(JSFunction callback);

@JS('cloudcliDshSignal')
external void signal(JSString type, JSString json);

@JS('cloudcliDshReply')
external JSPromise<JSBoolean> sendReply(JSString text);

@JS('cloudcliDshPluginAction')
external JSPromise<JSBoolean> sendPluginAction(JSString json);

@JS('cloudcliDshInstallNormalizer')
external void installNormalizer(JSFunction callback);

void main() {
  installNormalizer(((JSString markdown) => fenceBareDshUiViews(markdown.toDart).toJS).toJS);
  runApp(const ProviderScope(child: NativeUiHost()));
}

class NativeUiHost extends StatefulWidget {
  const NativeUiHost({super.key});

  @override
  State<NativeUiHost> createState() => _NativeUiHostState();
}

class _NativeUiHostState extends State<NativeUiHost> {
  final contentKey = GlobalKey();
  Map<String, dynamic> payload = {};
  double? priorHeight;
  final _assets = <String, ({String encoded, MemoryImage image})>{};

  ImageProvider? resolveAsset(String src) {
    final assets = payload['assets'];
    final encoded = assets is Map ? assets[src] : null;
    if (encoded is! String) return null;
    final existing = _assets[src];
    if (existing?.encoded == encoded) return existing?.image;
    final image = MemoryImage(base64Decode(encoded));
    _assets[src] = (encoded: encoded, image: image);
    return image;
  }

  @override
  void initState() {
    super.initState();
    subscribe(
      ((JSString data) {
        final value = jsonDecode(data.toDart);
        if (mounted && value is Map<String, dynamic>) {
          setState(() {
            payload = value;
            final assets = value['assets'];
            _assets.removeWhere((key, _) => assets is! Map || !assets.containsKey(key));
          });
          measure();
        }
      }).toJS,
    );
  }

  void measure() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final size = contentKey.currentContext?.size;
      if (!mounted || size == null || size.height == priorHeight) return;
      priorHeight = size.height;
      signal('height'.toJS, jsonEncode(size.height.ceil()).toJS);
    });
  }

  Future<bool> reply(String text) async =>
      (await sendReply(text.toJS).toDart).toDart;

  Future<bool> invokePluginAction(PluginAction action) async {
    try {
      final result = await sendPluginAction(
        jsonEncode({
          'id': action.id,
          'value': action.args,
          'source': action.source.name,
          'gestureAt': action.gestureAt?.millisecondsSinceEpoch,
        }).toJS,
      ).toDart;
      return result.toDart;
    } catch (_) {
      return false;
    }
  }

  ThemeData withBrowserFonts(ThemeData theme) => theme.copyWith(
    textTheme: theme.textTheme.apply(fontFamilyFallback: const ['CloudCliCjk']),
  );

  @override
  Widget build(BuildContext context) {
    final language = payload['language'] as String? ?? 'zh';
    final locale = language.startsWith('zh')
        ? const Locale('zh', 'CN')
        : const Locale('en');
    AppLocale.use(locale);
    final source = payload['source'];
    final interactive = payload['canReply'] == true;
    final response = payload['response'];
    final parsedReply = response is String ? parseDshUiReply(response) : null;
    final state = parsedReply != null
        ? DshUiState(DshUiInteraction.answered, reply: parsedReply)
        : interactive
        ? DshUiState.live
        : payload['running'] == true
        ? DshUiState.running
        : DshUiState.expired;
    final Widget? view = payload.containsKey('toolCard')
        ? PluginToolCard(
            parse: parsePluginView(
              payload['toolCard'],
              budget: PluginViewBudget.toolCard,
            ),
            fallback: const SizedBox.shrink(),
            details: false,
          )
        : payload.containsKey('view')
        ? PluginView(
            view: payload['view'],
            data: payload['data'],
            imageResolver: resolveAsset,
            // A permission check can disable its controls, but it remains a panel.
            budget: PluginViewBudget.panel,
            onAction: payload['pluginPanel'] == true ? invokePluginAction : null,
          )
        : source is String
        ? DshUiScope(
            sessionId: payload['sessionId'] as String? ?? '',
            messageId: payload['messageId'] as String? ?? '',
            state: state,
            onReply: interactive ? reply : null,
            onAskResend: interactive ? reply : null,
            child: DshUiBlock(
              source: source,
              streaming: payload['streaming'] == true,
              closed: payload['closed'] != false,
            ),
          )
        : null;
    measure();
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: withBrowserFonts(
        buildLightTheme(glyphLocale: locale, glassBlur: false),
      ),
      darkTheme: withBrowserFonts(
        buildDarkTheme(glyphLocale: locale, glassBlur: false),
      ),
      themeMode: payload['dark'] == true ? ThemeMode.dark : ThemeMode.light,
      locale: locale,
      supportedLocales: AppLocale.supported,
      localizationsDelegates: L10n.localizationsDelegates,
      home: Material(
        color: Colors.transparent,
        child: SingleChildScrollView(
          child: NotificationListener<SizeChangedLayoutNotification>(
            onNotification: (notification) {
              measure();
              return false;
            },
            child: SizeChangedLayoutNotifier(
              child: Container(
                key: contentKey,
                width: double.infinity,
                child: view,
              ),
            ),
          ),
        ),
      ),
    );
  }
}
