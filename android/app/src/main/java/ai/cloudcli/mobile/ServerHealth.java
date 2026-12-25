package ai.cloudcli.mobile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

/** A bounded check of the selected CloudCLI base path's public health endpoint. */
final class ServerHealth {
    private static final int TIMEOUT_MS = 4000;
    private static final int MAX_BODY_BYTES = 4096;
    private static final long FRESH_NANOS = TimeUnit.SECONDS.toNanos(30);

    static final class Result {
        final boolean online;
        final long latencyMs;
        final String version;
        final String label;
        final String checkedTime = new java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.ROOT).format(new java.util.Date());
        final boolean unreachable;
        private final long checkedAt = System.nanoTime();

        Result(boolean online, String label) {
            this(online, label, false);
        }

        Result(boolean online, String label, boolean unreachable) {
            this(online, label, unreachable, 0, "");
        }

        private Result(boolean online, String label, boolean unreachable, long latencyMs, String version) {
            this.latencyMs = latencyMs;
            this.version = version;
            this.unreachable = unreachable;
            this.online = online;
            this.label = label;
        }

        boolean isFresh() {
            return System.nanoTime() - checkedAt < FRESH_NANOS;
        }
    }

    private ServerHealth() {}

    static Result check(String workspaceUrl) {
        return check(workspaceUrl, false);
    }

    static Result checkTunnel(String workspaceUrl) {
        return check(workspaceUrl, true);
    }

    private static Result check(String workspaceUrl, boolean loopback) {
        long started = System.nanoTime();
        HttpURLConnection connection = null;
        try {
            URL url = new URL(workspaceUrl + "health");
            connection = (HttpURLConnection) (loopback ? url.openConnection(Proxy.NO_PROXY) : url.openConnection());
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestProperty("Accept", "application/json");
            int status = connection.getResponseCode();
            if (status == 401 || status == 403) return new Result(false, "健康检查需要访问权限");
            if (status == 404) return new Result(false, "未找到健康检查接口");
            if (status != 200) return new Result(false, "响应异常 · HTTP " + status);
            String version;
            try (InputStream input = connection.getInputStream();
                 ByteArrayOutputStream body = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[1024];
                int length;
                while ((length = input.read(buffer)) != -1) {
                    if (body.size() + length > MAX_BODY_BYTES || System.nanoTime() - started > TimeUnit.SECONDS.toNanos(8)) {
                        return new Result(false, "健康检查响应异常");
                    }
                    body.write(buffer, 0, length);
                }
                JSONObject result = new JSONObject(new String(body.toByteArray(), StandardCharsets.UTF_8));
                version = result.optString("version");
                if (!"ok".equals(result.optString("status"))
                        || (result.optString("version").isEmpty() && result.optString("installMode").isEmpty())) {
                    return new Result(false, "地址未返回 CloudCLI 状态");
                }
            }
            long elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
            String suffix = version.matches("[0-9][0-9A-Za-z.+-]{0,23}") ? " · v" + version : "";
            long latency = Math.max(1, elapsed);
            return new Result(true, "在线 · " + latency + " ms" + suffix, false, latency,
                    suffix.isEmpty() ? "" : "v" + version);
        } catch (SocketTimeoutException timeout) {
            return new Result(false, "连接超时");
        } catch (IOException unavailable) {
            return new Result(false, "无法连接", true);
        } catch (JSONException invalid) {
            return new Result(false, "地址未返回 CloudCLI 状态");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
