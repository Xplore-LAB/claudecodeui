package ai.cloudcli.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.IOException;
import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Distribution is chosen at build time, never by a workspace or a WebView. */
final class UpdateFeed {
    private static final String REPOSITORY = "Xplore-LAB/claudecodeui";
    static final String PUBLIC_URL = "https://api.github.com/repos/" + REPOSITORY + "/releases?per_page=30";
    private static final Pattern APK = Pattern.compile("CloudCLI-Android-(\\d+\\.\\d+\\.\\d+)-([1-9]\\d{0,8})\\.apk");

    final int code;
    final String name, hash, url;
    final boolean preview;

    private UpdateFeed(int code, String name, String hash, String url, boolean preview) throws IOException {
        if (code < 1 || !name.matches("\\d+\\.\\d+\\.\\d+") || !hash.matches("[a-f0-9]{64}")) {
            throw new IOException("Invalid update metadata");
        }
        this.code = code;
        this.name = name;
        this.hash = hash;
        this.url = url;
        this.preview = preview;
    }

    static UpdateFeed privateRelease(String base, String text) throws Exception {
        JSONObject manifest = new JSONObject(text);
        int code = manifest.getInt("versionCode");
        return new UpdateFeed(code, manifest.getString("versionName"), manifest.getString("sha256"),
            base + "cloudcli-" + code + ".apk", false);
    }

    static UpdateFeed publicRelease(String text, boolean previews) throws Exception {
        JSONArray releases = new JSONArray(text);
        UpdateFeed latest = null;
        for (int i = 0; i < releases.length(); i++) {
            JSONObject release = releases.optJSONObject(i);
            if (release == null || !Boolean.FALSE.equals(release.opt("draft"))
                || !(release.opt("prerelease") instanceof Boolean)) continue;
            boolean preview = release.getBoolean("prerelease");
            String tag = release.optString("tag_name");
            JSONArray assets = release.optJSONArray("assets");
            if (preview && !previews || !tag.matches("v\\d+\\.\\d+\\.\\d+-xplore\\.\\d+") || assets == null) continue;
            for (int j = 0; j < assets.length(); j++) {
                JSONObject asset = assets.optJSONObject(j);
                if (asset == null || !"uploaded".equals(asset.optString("state"))) continue;
                String file = asset.optString("name");
                Matcher match = APK.matcher(file);
                if (!match.matches()) continue;
                int code = Integer.parseInt(match.group(2));
                String digest = asset.optString("digest");
                if (!digest.matches("sha256:[a-f0-9]{64}")) throw new IOException("Missing APK checksum");
                if (latest == null || code > latest.code) {
                    latest = new UpdateFeed(code, match.group(1), digest.substring(7),
                        "https://github.com/" + REPOSITORY + "/releases/download/" + tag + "/" + file, preview);
                }
            }
        }
        return latest;
    }

    static boolean assetRedirect(URL url) {
        return "https".equals(url.getProtocol()) && url.getUserInfo() == null
            && (url.getPort() == -1 || url.getPort() == 443)
            && ("release-assets.githubusercontent.com".equals(url.getHost())
                || "objects.githubusercontent.com".equals(url.getHost()));
    }
}
