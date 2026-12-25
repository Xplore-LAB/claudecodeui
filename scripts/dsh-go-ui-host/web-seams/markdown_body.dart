// Browser adapter for the application-wide Markdown renderer.
import 'package:flutter/material.dart';
import 'package:gpt_markdown/gpt_markdown.dart';

class MarkdownBody extends StatelessWidget {
  const MarkdownBody({
    super.key,
    required this.text,
    this.selectable = true,
    this.secondary = false,
  });

  final String text;
  final bool selectable;
  final bool secondary;

  @override
  Widget build(BuildContext context) {
    final style = Theme.of(context).textTheme.bodyMedium;
    final markdown = GptMarkdown(
      text,
      // Raw Markdown is model output. Plugin images use their own upstream
      // validated renderer; inline Markdown cannot fetch a remote resource.
      imageBuilder: (_, _, _, _) => const Icon(Icons.image_outlined, size: 16),
      style: secondary
          ? style?.copyWith(
              color: Theme.of(context).colorScheme.onSurfaceVariant,
            )
          : style,
    );
    return selectable ? SelectionArea(child: markdown) : markdown;
  }
}
