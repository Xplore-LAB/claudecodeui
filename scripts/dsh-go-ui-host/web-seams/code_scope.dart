// Inline card code is presentation-only and has no application reply route.
import 'package:flutter/material.dart';

abstract final class MarkdownReplyScope {
  static bool of(BuildContext context) => false;
}

abstract final class MermaidPreviewPage {
  static Route<void> route({required String source}) => MaterialPageRoute(
    builder: (_) => Scaffold(
      appBar: AppBar(title: const Text('Mermaid')),
      body: SingleChildScrollView(child: SelectableText(source)),
    ),
  );
}
