package ai.cloudcli.mobile;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;
import org.json.JSONObject;

/** One owner-panel sample. The login belongs to the saved origin, even for a temporary SSH port. */
final class HostSnapshot {
    private static final String PATH = "api/host-metrics";
    private static final Sample UNAVAILABLE = new Sample("性能数据暂不可用");
    private static final Sample LOGIN = new Sample("登录工作台后可查看性能");
    private static final String PAGE = "<!doctype html><meta charset=utf-8>"
            + "<script>const token=localStorage.getItem('auth-token');"
            + "fetch('api/host-metrics',{cache:'no-store',redirect:'error',mode:'same-origin',"
            + "headers:token?{Authorization:'Bearer '+token}:{}}).catch(()=>{});</script>";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final WebView probe;
    private final SshTunnel temporary;
    private final Runnable timeout = () -> finish(UNAVAILABLE);
    private Consumer<Sample> callback;

    HostSnapshot(Context context, String origin, SshTunnel tunnel, Consumer<Sample> callback) {
        this.callback = callback;
        temporary = tunnel;
        probe = new WebView(context);
        probe.getSettings().setAllowFileAccess(false);
        probe.getSettings().setAllowContentAccess(false);
        probe.getSettings().setDomStorageEnabled(true);
        probe.getSettings().setJavaScriptEnabled(true);
        String endpoint = origin + PATH;
        probe.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                // Never load remote content into the probe. Only the fixed panel GET may leave it.
                if ("GET".equals(request.getMethod()) && endpoint.equals(request.getUrl().toString())) {
                    String authorization = null;
                    for (java.util.Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
                        if ("Authorization".equalsIgnoreCase(header.getKey())) authorization = header.getValue();
                    }
                    Sample result = read(endpoint, tunnel, authorization);
                    main.post(() -> finish(result));
                }
                return new WebResourceResponse("text/plain", "UTF-8", null);
            }
        });
        main.postDelayed(timeout, 9000);
        probe.loadDataWithBaseURL(origin, PAGE, "text/html", "UTF-8", null);
    }

    void close() {
        if (callback == null) return;
        callback = null;
        main.removeCallbacks(timeout);
        probe.stopLoading();
        probe.destroy();
        if (temporary != null) temporary.close();
    }

    private void finish(Sample result) {
        if (callback == null) return;
        Consumer<Sample> done = callback;
        close();
        done.accept(result);
    }

    private static Sample read(String endpoint, SshTunnel tunnel, String authorization) {
        HttpURLConnection connection = null;
        try {
            if (tunnel != null && !tunnel.isConnected()) return UNAVAILABLE;
            URL url = new URL(tunnel == null ? endpoint : tunnel.url + PATH);
            connection = (HttpURLConnection) (tunnel == null ? url.openConnection() : url.openConnection(Proxy.NO_PROXY));
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(3500);
            connection.setReadTimeout(4000);
            connection.setRequestProperty("Accept", "application/json");
            if (authorization != null && authorization.startsWith("Bearer ")) {
                connection.setRequestProperty("Authorization", authorization);
            }
            String cookie = CookieManager.getInstance().getCookie(endpoint);
            if (cookie != null) connection.setRequestProperty("Cookie", cookie);
            int code = connection.getResponseCode();
            if (code == 401) return LOGIN;
            if (code == 403) return new Sample("仅工作台所有者可查看性能");
            if (code != 200) return UNAVAILABLE;
            try (InputStream input = connection.getInputStream();
                 ByteArrayOutputStream body = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[1024];
                int length;
                while ((length = input.read(buffer)) != -1) {
                    if (body.size() + length > 16384) return UNAVAILABLE;
                    body.write(buffer, 0, length);
                }
                return new Sample(new JSONObject(new String(body.toByteArray(), StandardCharsets.UTF_8)));
            }
        } catch (Exception unavailable) {
            return UNAVAILABLE;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    static final class Sample {
        final String notice;
        final int[] values;
        final String host, graphics, memory, disk;

        Sample(String notice) {
            this.notice = notice;
            values = null;
            host = graphics = memory = disk = "—";
        }

        Sample(JSONObject data) {
            notice = null;
            JSONObject gpu = data.optJSONObject("gpu");
            host = field(data, "host");
            double degrees = gpu == null ? Double.NaN : gpu.optDouble("temperature");
            graphics = field(gpu, "name") + (degrees >= 0 && degrees <= 150
                    ? " · " + Math.round(degrees) + "°C" : "");
            memory = space(data.optJSONObject("memory"));
            disk = space(data.optJSONObject("disk"));
            values = new int[] {percent(data.optDouble("cpu")), gpu == null ? -1 : percent(gpu.optDouble("usage")),
                    capacity(data.optJSONObject("memory")), capacity(data.optJSONObject("disk"))};
        }

        private static String field(JSONObject data, String key) {
            Object value = data == null ? null : data.opt(key);
            return value instanceof String && !((String) value).trim().isEmpty() ? ((String) value).trim() : "—";
        }

        private static String space(JSONObject data) {
            if (capacity(data) < 0) return "—";
            double total = data.optDouble("total"), used = data.optDouble("used");
            return size(used) + " / " + size(total) + "\n剩余 " + size(total - used);
        }

        private static String size(double bytes) {
            String[] units = {"B", "KiB", "MiB", "GiB", "TiB", "PiB"};
            int unit = 0;
            while (bytes >= 1024 && unit < units.length - 1) {
                bytes /= 1024;
                unit++;
            }
            return String.format(java.util.Locale.ROOT, "%.1f %s", bytes, units[unit]);
        }

        private static int capacity(JSONObject data) {
            if (data == null || !(data.optDouble("total") > 0)) return -1;
            return percent(100 * data.optDouble("used") / data.optDouble("total"));
        }

        private static int percent(double value) {
            return value >= 0 && value <= 100 ? (int) Math.round(value) : -1;
        }
    }
}
