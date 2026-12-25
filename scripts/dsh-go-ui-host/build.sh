#!/usr/bin/env bash
set -euo pipefail

# Run against a disposable checkout of this DSH Go revision.
readonly upstream_revision=2068c27ec3b9022d18f08adbba4abf9564d905a4
readonly adapter="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly checkout="$(cd -- "${1:?Pass a DSH Go checkout}" && pwd)"
readonly flutter="${2:-flutter}"
readonly cjk_collection="${DSH_UI_CJK_FONT:-/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc}"
readonly cjk_notice="${DSH_UI_CJK_NOTICE:-/usr/share/doc/fonts-noto-cjk/copyright}"
readonly base_href="${3:-/dsh-go-ui/}"

if [[ "$(git -C "$checkout" rev-parse HEAD)" != "$upstream_revision" ]]; then
  printf 'Expected DSH Go revision %s\n' "$upstream_revision" >&2
  exit 1
fi
if [[ "$base_href" != /*/ ]]; then
  printf 'The Web base href must begin and end with a slash.\n' >&2
  exit 1
fi

cd "$checkout/app"
mkdir -p web
install -m 644 "$adapter/index.html" web/index.html
install -m 644 "$adapter/bridge.js" web/bridge.js
install -m 644 "$adapter/main.dart" lib/cloudcli_dsh_go_host.dart
python3 "$adapter/install-seams.py" "$PWD"
test -r "$cjk_collection" && test -r "$cjk_notice"
python3 - "$cjk_collection" <<'PYFONT'
from fontTools.ttLib import TTCollection
import sys

fonts = TTCollection(sys.argv[1], lazy=True)
font = next((font for font in fonts.fonts
             if font["name"].getDebugName(1) == "Noto Sans CJK SC"), None)
if font is None:
    raise SystemExit("The font collection does not contain Noto Sans CJK SC")
font.save("assets/fonts/CloudCliCjk.otf")
PYFONT
"$flutter" pub get
"$flutter" gen-l10n
"$flutter" build web --no-pub --no-wasm-dry-run --no-web-resources-cdn --base-href "$base_href" --target lib/cloudcli_dsh_go_host.dart
test -s build/web/index.html
test -s build/web/main.dart.js
install -m 644 "$checkout/LICENSE" build/web/DSH-Go-LICENSE.txt
install -m 644 "$checkout/THIRD_PARTY_NOTICES.md" build/web/DSH-Go-THIRD-PARTY.md
install -m 644 "$cjk_notice" build/web/Noto-CJK-LICENSE.txt
printf '{"channel":"cloudcli-dsh-go-v1","revision":"%s"}\n' "$upstream_revision" > build/web/manifest.json
