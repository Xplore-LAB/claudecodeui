"""Limit the Web entry point's dependencies to browser-compatible host seams."""

from pathlib import Path
import sys

app = Path(sys.argv[1])
seams = Path(__file__).resolve().parent / "web-seams"

for target, adapter in (
    ("lib/ui/chat/render/markdown_body.dart", "markdown_body.dart"),
    ("lib/ui/chat/media/media_viewer.dart", "media_viewer.dart"),
    ("lib/ui/chat/render/cloudcli_code_scope.dart", "code_scope.dart"),
):
    (app / target).write_bytes((seams / adapter).read_bytes())


def replace_import(path: str, original: str, replacement: str) -> None:
    file = app / path
    source = file.read_text()
    if source.count(original) != 1:
        if replacement and replacement in source and original not in source:
            return
        if not replacement and original not in source:
            return
        raise ValueError(f"Unexpected upstream import in {file}")
    file.write_text(source.replace(original, replacement))


replace_import(
    "lib/ui/chat/render/code_block.dart",
    "import 'markdown_blocks.dart' show MarkdownReplyScope;",
    "import 'cloudcli_code_scope.dart';",
)
replace_import(
    "lib/ui/chat/render/code_block.dart", "import 'mermaid_preview.dart';\n", ""
)
replace_import(
    "lib/ui/chat/dsh_ui/dsh_ui_reply.dart",
    "import 'package:dsh_client/dsh_client.dart';",
    "import 'package:dsh_client/src/transcript.dart' "
    "show ChatItem, AssistantChatItem, UserChatItem;",
)

# Dart's Platform.operatingSystem throws in browsers. Keep the upstream theme
# and simply skip the native OHOS override in this Web-only checkout.
replace_import(
    "lib/ui/theme/app_theme.dart",
    "platform: themePlatformFor(Platform.operatingSystem),",
    "platform: null,",
)

# The card host consumes inline views and fonts, not the mobile app's bundled
# pets, wallpapers, shell resources or authentication pages.
pubspec = app / "pubspec.yaml"
config = pubspec.read_text()
if "\n  assets:\n" in config:
    start = config.index("\n  assets:\n")
    end = config.index("\n  # To add assets", start)
    config = config[:start] + "\n" + config[end:]
declaration = """    - family: CloudCliCjk
      fonts:
        - asset: assets/fonts/CloudCliCjk.otf
"""
if declaration not in config:
    config = config.replace("  fonts:\n", "  fonts:\n" + declaration, 1)
pubspec.write_text(config)

replace_import(
    "lib/ui/chat/dsh_ui/dsh_ui_chart.dart",
    "TextPainter(text: span, textDirection:",
    "TextPainter(text: TextSpan(style: const TextStyle(fontFamilyFallback: ['CloudCliCjk']), children: [span]), textDirection:",
)
