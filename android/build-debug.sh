#!/usr/bin/env bash
set -euo pipefail
project_dir="$(cd "$(dirname "$0")" && pwd)"
sdk_dir="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/Android/Sdk}}"
build_tools="${ANDROID_BUILD_TOOLS:-$sdk_dir/build-tools/34.0.0}"
android_jar="${ANDROID_JAR:-$sdk_dir/platforms/android-34/android.jar}"
jdk_bin="${JAVA_HOME:+$JAVA_HOME/bin/}"
output_dir="$project_dir/build"
aapt_bin="${AAPT:-$build_tools/aapt}"
dependency_dir="$output_dir/dependencies"
mkdir -p "$dependency_dir" "$project_dir/../release/android"
scratch_dir=$(mktemp -d "$output_dir/compile.XXXXXX")
trap 'rm -rf -- "$scratch_dir"' EXIT
mkdir -p "$scratch_dir/classes" "$scratch_dir/dex" "$scratch_dir/generated"

download_dependency() {
    local coordinate="$1" digest="$2" target="$dependency_dir/${1##*/}" temporary
    if [[ -f "$target" ]] && printf '%s  %s\n' "$digest" "$target" | sha256sum -c --status; then return; fi
    temporary=$(mktemp "$dependency_dir/download.XXXXXX")
    if ! curl --fail --silent --show-error --location --max-time 60 \
        "https://repo.maven.apache.org/maven2/$coordinate" -o "$temporary"; then
        curl --fail --silent --show-error --location --max-time 60 --noproxy repo.maven.apache.org \
            "https://repo.maven.apache.org/maven2/$coordinate" -o "$temporary" || { rm -f -- "$temporary"; return 1; }
    fi
    if ! printf '%s  %s\n' "$digest" "$temporary" | sha256sum -c --status; then
        rm -f -- "$temporary"
        printf 'Dependency checksum mismatch: %s\n' "$coordinate" >&2
        return 1
    fi
    mv -- "$temporary" "$target"
}

download_dependency 'com/github/mwiede/jsch/2.28.8/jsch-2.28.8.jar' 2afca1357d816028f2ac33f22407d2488a68406682973949cebb1b8ea6688a8b
download_dependency 'org/bouncycastle/bcprov-jdk18on/1.87/bcprov-jdk18on-1.87.jar' 12d2d3dd82a9ec15e92ec7c7943ee64f6097c6dc12c07e984f1693b77565b9aa
python3 - "$dependency_dir" "$scratch_dir" "$project_dir/../config/sites.local.json" <<'PY'
from pathlib import Path
from zipfile import ZipFile
import json, re, sys
from urllib.parse import urlsplit

dependencies, scratch, config = map(Path, sys.argv[1:])
settings = json.loads(config.read_text()) if config.exists() else {}
sites = list(settings.get("sites", {}).values())
base = settings.get("androidUpdateBase", "")
if any(not re.fullmatch(r"[a-zA-Z0-9.-]+", host) for host in sites):
    raise ValueError("Expected an explicit hostname for each site")
url = urlsplit(base)
if base and (url.scheme not in ("https", "http") or not url.hostname or url.username is not None
             or url.query or url.fragment or not base.endswith("/")):
    raise ValueError("Expected an Android update URL ending in / without credentials")
(scratch / "generated/LocalEndpoints.java").write_text(
    "package ai.cloudcli.mobile;\nfinal class LocalEndpoints {\n"
    "    static final boolean PUBLIC_UPDATES = " + str(not config.exists()).lower() + ";\n"
    "    static final String UPDATE_BASE = " + json.dumps(base) + ";\n"
    "    static final String[] SITES = {" + ", ".join(map(json.dumps, sites)) + "};\n}\n")
for source, name in [("jsch-2.28.8.jar", "jsch"), ("bcprov-jdk18on-1.87.jar", "bcprov")]:
    with ZipFile(dependencies / source) as upstream, ZipFile(scratch / (name + ".jar"), "w") as base:
        for entry in upstream.namelist():
            if entry.endswith(".class") and not entry.startswith("META-INF/") and entry != "module-info.class":
                base.writestr(entry, upstream.read(entry))
            if entry.startswith("META-INF/LICENSE"):
                (scratch / (name + "-" + Path(entry).name)).write_bytes(upstream.read(entry))
PY

"$aapt_bin" package -f -M "$project_dir/app/src/main/AndroidManifest.xml" -S "$project_dir/app/src/main/res" -I "$android_jar" -F "$output_dir/resources.apk"
"$aapt_bin" package -f -m -J "$scratch_dir/generated" -M "$project_dir/app/src/main/AndroidManifest.xml" -S "$project_dir/app/src/main/res" -I "$android_jar"
mapfile -d '' java_sources < <(find "$project_dir/app/src/main/java" "$scratch_dir/generated" -name '*.java' -print0)
"${jdk_bin}javac" -g --release 8 -classpath "$android_jar:$scratch_dir/jsch.jar:$scratch_dir/bcprov.jar" -d "$scratch_dir/classes" "${java_sources[@]}"
mapfile -d '' class_files < <(find "$scratch_dir/classes" -name '*.class' -print0)
"${jdk_bin}java" -cp "${D8_JAR:-$build_tools/lib/d8.jar}" com.android.tools.r8.D8 --min-api 26 --lib "$android_jar" --output "$scratch_dir/dex" \
    "${class_files[@]}" "$scratch_dir/jsch.jar" "$scratch_dir/bcprov.jar"
python3 - "$output_dir" "$scratch_dir" <<'PY'
from pathlib import Path
from zipfile import ZipFile, ZIP_STORED, ZIP_DEFLATED
import shutil, struct, sys
p = Path(sys.argv[1])
scratch = Path(sys.argv[2])
shutil.copyfile(p / 'resources.apk', p / 'unsigned.apk')
with ZipFile(p / 'unsigned.apk', 'a') as apk:
    for entry in sorted((scratch / 'dex').glob('classes*.dex')):
        apk.write(entry, entry.name, compress_type=ZIP_DEFLATED)
    for notice in sorted(scratch.glob('*-LICENSE*')):
        apk.write(notice, 'assets/licenses/' + notice.name)
# Align every uncompressed ZIP entry before signing (Android R+ requires
# resources.arsc to be stored and aligned even when there are no native libs).
with ZipFile(p / 'unsigned.apk') as source, ZipFile(p / 'aligned.apk', 'w') as target:
    for info in source.infolist():
        if info.filename == 'resources.arsc':
            info.compress_type = ZIP_STORED
        if info.compress_type == ZIP_STORED:
            offset = target.fp.tell() + 30 + len(info.filename.encode('utf-8')) + len(info.extra)
            padding = (-offset) % 4
            if padding:
                info.extra += struct.pack('<HH', 0xd935, padding) + bytes(padding)
        target.writestr(info, source.read(info.filename))
PY
if [[ ! -f "$output_dir/debug.keystore" ]]; then
  "${jdk_bin}keytool" -genkeypair -keystore "$output_dir/debug.keystore" -storepass android -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=CloudCLI Local Debug,O=CloudCLI,C=CN'
fi
apk_path="$project_dir/../release/android/cloudcli-debug.apk"
"${jdk_bin}java" -jar "$build_tools/lib/apksigner.jar" sign --ks "$output_dir/debug.keystore" --ks-pass pass:android --out "$scratch_dir/signed.apk" "$output_dir/aligned.apk"
"${jdk_bin}java" -jar "$build_tools/lib/apksigner.jar" verify --verbose "$scratch_dir/signed.apk"
mv -- "$scratch_dir/signed.apk" "$apk_path"
if [[ -f "$scratch_dir/signed.apk.idsig" ]]; then mv -- "$scratch_dir/signed.apk.idsig" "$apk_path.idsig"; fi
printf 'APK: %s\n' "$apk_path"
