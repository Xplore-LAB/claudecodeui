package ai.cloudcli.mobile;

import java.net.URL;
import java.util.Collections;

public final class UpdateFeedTest {
    private static final String HASH = String.join("", Collections.nCopies(64, "e"));
    private static String row(boolean preview, int code) {
        return "{\"draft\":false,\"prerelease\":" + preview + ",\"tag_name\":\"v1.37.4-xplore.5\","
            + "\"assets\":[{\"name\":\"CloudCLI-Android-0.9.23-" + code + ".apk\",\"state\":\"uploaded\","
            + "\"browser_download_url\":\"https://example.invalid\",\"digest\":\"sha256:" + HASH + "\"}]}";
    }
    public static void main(String[] args) throws Exception {
        String prod = row(false, 36);
        String releases = "[" + row(true, 37) + "," + prod + "," + row(false, 35) + "]";
        UpdateFeed release = UpdateFeed.publicRelease(releases, false);
        assert release.code == 36 && release.hash.equals(HASH) && !release.preview;
        assert release.url.equals("https://github.com/Xplore-LAB/claudecodeui/releases/download/v1.37.4-xplore.5/CloudCLI-Android-0.9.23-36.apk");
        assert UpdateFeed.publicRelease(releases, true).code == 37;
        for (String invalid : new String[]{prod.replace("false","true"), prod.replace("v1.","../"), prod.replace("apk","txt"),
                prod.replace("uploaded","starter"), prod.replace("-36.","-036.")}) {
            assert UpdateFeed.publicRelease("[" + invalid + "]", true) == null;
        }
        try {
            UpdateFeed.publicRelease("[" + prod.replace(HASH, "bad") + "]", true);
            throw new AssertionError();
        } catch (java.io.IOException expected) {}
        assert UpdateFeed.assetRedirect(new URL("https://release-assets.githubusercontent.com/demo"));
        assert !UpdateFeed.assetRedirect(new URL("https://release-assets.githubusercontent.com.invalid/file"));
        assert !UpdateFeed.assetRedirect(new URL("http://objects.githubusercontent.com/file"));
        assert !UpdateFeed.assetRedirect(new URL("https://test@objects.githubusercontent.com/file"));
        String json = "{\"versionCode\":35,\"versionName\":\"0.9.22\",\"sha256\":\"" + HASH + "\"}";
        assert UpdateFeed.privateRelease("https://local/", json).url.equals("https://local/cloudcli-35.apk");
    }
}
