package ai.cloudcli.mobile;

import java.net.URI;
import java.security.SecureRandom;
import java.util.Locale;
import org.json.JSONException;
import org.json.JSONObject;

/** SSH endpoint and CloudCLI HTTP port on that machine. Credentials are stored separately. */
final class SshConnection {
    private static final SecureRandom RANDOM = new SecureRandom();
    final String host;
    final int port;
    final String username;
    final String fingerprint;
    final int webPort;
    final String webPath;
    final boolean managed;

    SshConnection(String host, String port, String username, String fingerprint, String webPort, String webPath, boolean managed) {
        this.managed = managed;
        this.host = normalizeHost(host);
        this.port = parsePort(port, "SSH 端口");
        this.username = username.trim();
        if (!this.username.matches("[A-Za-z0-9_.@-]{1,128}")) throw new IllegalArgumentException("请输入有效的 SSH 用户名");
        this.fingerprint = fingerprint.trim().replaceFirst("=$", "");
        if (!this.fingerprint.isEmpty() && !this.fingerprint.matches("SHA256:[A-Za-z0-9+/]{43}")) {
            throw new IllegalArgumentException("主机指纹应为 SHA256:… 格式，也可以留空并在首次连接时核对");
        }
        this.webPort = parsePort(webPort, "CloudCLI 端口");
        String path = webPath.trim();
        if (!path.matches("/[A-Za-z0-9._~/-]*") || path.contains("//") || !URI.create(path).normalize().getPath().equals(path)
                || path.equals("/..") || path.startsWith("/../")) throw new IllegalArgumentException("请输入有效的 CloudCLI 路径，例如 /cloudcli/");
        this.webPath = path.endsWith("/") ? path : path + "/";
    }

    private static String normalizeHost(String value) {
        try {
            String host = value.trim();
            if (host.contains(":") && !host.startsWith("[")) host = "[" + host + "]";
            URI address = URI.create("ssh://" + host);
            if (address.getHost() != null && host.equals(address.getHost())) {
                return host.replace("[", "").replace("]", "").toLowerCase(Locale.ROOT);
            }
        } catch (IllegalArgumentException ignored) { }
        throw new IllegalArgumentException("请填写 SSH 主机名或 IP 地址，端口单独填写");
    }

    private static int parsePort(String value, String label) {
        String digits = value.trim();
        if (digits.matches("[0-9]{1,5}")) {
            int port = Integer.parseInt(digits);
            if (port >= 1 && port <= 65535) return port;
        }
        throw new IllegalArgumentException(label + "必须在 1 到 65535 之间");
    }

    String displayAddress() {
        return username + "@" + (host.contains(":") ? "[" + host + "]" : host) + ":" + port;
    }

    String newLocalUrl() {
        // A stable, separate loopback address gives every profile its own cookie scope as well as origin.
        return "http://127." + (1 + RANDOM.nextInt(254)) + "." + RANDOM.nextInt(256) + "."
                + (1 + RANDOM.nextInt(254)) + ":" + (49152 + RANDOM.nextInt(16384)) + webPath;
    }

    boolean ownsLocalUrl(URI origin) {
        return "http".equals(origin.getScheme()) && origin.getHost() != null
                && origin.getHost().matches("127(?:\\.[0-9]{1,3}){3}") && origin.getPort() >= 49152
                && origin.getPort() <= 65535 && webPath.equals(origin.getRawPath())
                && origin.getRawUserInfo() == null && origin.getRawQuery() == null && origin.getRawFragment() == null;
    }

    boolean sameDestination(SshConnection other) {
        return other != null && host.equals(other.host) && port == other.port && username.equals(other.username)
                && fingerprint.equals(other.fingerprint) && webPort == other.webPort && webPath.equals(other.webPath);
    }

    SshConnection withFingerprint(String pin) {
        return new SshConnection(host, Integer.toString(port), username, pin, Integer.toString(webPort), webPath, managed);
    }

    JSONObject toJson() throws JSONException {
        return new JSONObject().put("host", host).put("port", port).put("username", username)
                .put("fingerprint", fingerprint).put("webPort", webPort).put("webPath", webPath).put("managed", managed);
    }

    static SshConnection fromJson(JSONObject entry) throws JSONException {
        return new SshConnection(entry.getString("host"), Integer.toString(entry.getInt("port")), entry.getString("username"),
                entry.optString("fingerprint"), Integer.toString(entry.getInt("webPort")), entry.getString("webPath"), entry.optBoolean("managed"));
    }
}
