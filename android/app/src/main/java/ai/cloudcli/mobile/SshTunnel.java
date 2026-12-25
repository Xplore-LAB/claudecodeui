package ai.cloudcli.mobile;

import com.jcraft.jsch.ChannelDirectTCPIP;
import com.jcraft.jsch.ChannelExec;
import java.util.function.BooleanSupplier;
import com.jcraft.jsch.HostKey;
import com.jcraft.jsch.HostKeyRepository;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.UserInfo;
import java.io.IOException;
import java.net.URI;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;
import java.util.function.Consumer;

/** Forwards a profile's private loopback origin to CloudCLI on the authenticated SSH host. */
final class SshTunnel implements AutoCloseable {
    private static final int SSH_TIMEOUT_MS = 8000;
    private static volatile SshTunnel notificationTransport;

    enum Stage {
        CONNECT("正在连接 SSH 主机…"), VERIFY_HOST("正在校验主机指纹…"), AUTHENTICATE("正在进行 SSH 认证…"),
        START_CLOUDCLI("正在启动远端 CloudCLI…"),
        FORWARD("正在建立端口转发…"), CHECK_CLOUDCLI("正在检查 CloudCLI…");

        final String label;
        Stage(String label) { this.label = label; }
    }

    static class Failure extends IOException {
        final boolean retryable;

        Failure(String message, boolean retryable) {
            super(message);
            this.retryable = retryable;
        }
    }

    static final class HostTrustRequired extends Failure {
        final String fingerprint;

        HostTrustRequired(String fingerprint) {
            super("请先核对并确认 SSH 主机指纹", false);
            this.fingerprint = fingerprint;
        }
    }

    static {
        // The APK uses the Java-8 classes of the multi-release SSH library.
        JSch.setConfig("ssh-ed25519", "com.jcraft.jsch.bc.SignatureEd25519");
        JSch.setConfig("keypairgen.eddsa", "com.jcraft.jsch.bc.KeyPairGenEdDSA");
        JSch.setConfig("xdh", "com.jcraft.jsch.bc.XDH");
    }

    final String url;
    private final Session session;

    private SshTunnel(String url, Session session) {
        this.url = url;
        this.session = session;
    }

    static void validateKey(SshCredentials credentials) throws IOException {
        JSch client = new JSch();
        try {
            loadKey(client, credentials);
        } finally {
            clearKey(client);
        }
    }

    private static void loadKey(JSch client, SshCredentials credentials) throws IOException {
        try {
            client.addIdentity("CloudCLI", credentials.privateKey, null,
                    credentials.passphrase.length == 0 ? null : credentials.passphrase);
            if (client.getIdentityRepository().getIdentities().firstElement().isEncrypted()) {
                throw new IOException("这把 SSH 私钥需要口令");
            }
        } catch (JSchException | RuntimeException invalid) {
            throw new IOException("无法读取 SSH 私钥，请检查文件和口令");
        }
    }

    private static void clearKey(JSch client) {
        try { client.removeAllIdentity(); } catch (JSchException ignored) { }
    }

    static SshTunnel connect(String url, SshConnection config, SshCredentials credentials, Consumer<Stage> progress) throws Failure {
        URI origin = URI.create(url);
        if (!config.ownsLocalUrl(origin)) throw new Failure("无效的 SSH 本地转发地址", false);
        JSch client = new JSch();
        Session session = null;
        PinnedHostKey pin = new PinnedHostKey(config.fingerprint, progress);
        try {
            try { if (!credentials.usesPassword()) loadKey(client, credentials); }
            catch (IOException invalidKey) { throw new Failure(invalidKey.getMessage(), false); }
            progress.accept(Stage.CONNECT);
            session = client.getSession(config.username, config.host, config.port);
            session.setHostKeyRepository(pin);
            session.setConfig("StrictHostKeyChecking", "yes");
            session.setConfig("PreferredAuthentications", credentials.usesPassword() ? "password" : "publickey");
            if (credentials.usesPassword()) session.setPassword(credentials.passphrase);
            session.setConfig("server_host_key", "ssh-ed25519,ecdsa-sha2-nistp256,ecdsa-sha2-nistp384,ecdsa-sha2-nistp521,rsa-sha2-512,rsa-sha2-256");
            session.setConfig("kex", "curve25519-sha256,curve25519-sha256@libssh.org,ecdh-sha2-nistp256,diffie-hellman-group14-sha256");
            session.setDaemonThread(true);
            session.setServerAliveInterval(15_000);
            session.setServerAliveCountMax(2);
            session.connect(SSH_TIMEOUT_MS);
            progress.accept(Stage.FORWARD);
            if (!config.managed) probeRemotePort(session, config.webPort);
            try {
                session.setPortForwardingL(origin.getHost(), origin.getPort(), "127.0.0.1", config.webPort, null, SSH_TIMEOUT_MS);
            } catch (JSchException unavailable) {
                throw new Failure("端口转发失败，手机无法监听本地端口", true);
            }
            return new SshTunnel(url, session);
        } catch (Failure | JSchException | RuntimeException failure) {
            if (session != null) session.disconnect();
            if (pin.presented != null) throw new HostTrustRequired(pin.presented);
            if (pin.rejected) throw new Failure("SSH 主机指纹已变化。请在服务器上核对后，在编辑页更新指纹", false);
            if (failure instanceof Failure) throw (Failure) failure;
            String reason = failure.getMessage();
            if (reason != null && reason.startsWith("Auth fail")) throw new Failure("SSH 认证失败，请检查用户名、密码或授权公钥", false);
            throw new Failure("无法建立 SSH 连接，请检查地址、端口和网络", true);
        } finally {
            clearKey(client);
        }
    }

    int openBrowserForward() throws Failure {
        int remotePort = 6096;
        try {
            probeRemotePort(session, remotePort);
            return session.setPortForwardingL("127.0.0.1", 0, "127.0.0.1", remotePort, null, SSH_TIMEOUT_MS);
        } catch (Failure | JSchException unavailable) {
            throw new Failure("无法连接服务器浏览器，请检查 noVNC 服务和 SSH 转发权限", true);
        }
    }

    void closeBrowserForward(int port) {
        try {
            session.delPortForwardingL("127.0.0.1", port);
        } catch (JSchException ignored) {
            // Disconnecting the SSH session also removes the listener.
        }
    }

    private static void probeRemotePort(Session session, int webPort) throws Failure {
        ChannelDirectTCPIP channel = null;
        try {
            channel = (ChannelDirectTCPIP) session.openChannel("direct-tcpip");
            channel.setHost("127.0.0.1");
            channel.setPort(webPort);
            channel.connect(SSH_TIMEOUT_MS);
            if (!channel.isConnected()) throw new JSchException("Forwarding probe closed");
        } catch (JSchException unavailable) {
            throw new Failure("端口转发失败，请检查 SSH 转发权限和服务器上的 CloudCLI 端口", true);
        } finally {
            if (channel != null) channel.disconnect();
        }
    }

    ServerHealth.Result awaitWorkspace(boolean managed, BooleanSupplier cancelled, Consumer<Stage> progress) throws Failure {
        progress.accept(Stage.CHECK_CLOUDCLI);
        ServerHealth.Result health = ServerHealth.checkTunnel(url);
        if (!managed || !health.unreachable || cancelled.getAsBoolean()) return health;
        progress.accept(Stage.START_CLOUDCLI);
        startCloudCli(cancelled);
        long deadline = android.os.SystemClock.elapsedRealtime() + 20_000;
        while (!cancelled.getAsBoolean() && health.unreachable && android.os.SystemClock.elapsedRealtime() < deadline) {
            android.os.SystemClock.sleep(500);
            if (!cancelled.getAsBoolean()) health = ServerHealth.checkTunnel(url);
        }
        return health;
    }

    void startCloudCli(BooleanSupplier cancelled) throws Failure {
        ChannelExec channel = null;
        try {
            if (cancelled.getAsBoolean()) return;
            channel = (ChannelExec) session.openChannel("exec");
            channel.setCommand("systemctl --user --no-ask-password --no-block start cloudcli.service");
            java.io.OutputStream discard = new java.io.OutputStream() {
                @Override public void write(int value) { }
                @Override public void write(byte[] bytes, int offset, int length) { }
            };
            channel.setOutputStream(discard);
            channel.setErrStream(discard);
            channel.connect(SSH_TIMEOUT_MS);
            long deadline = android.os.SystemClock.elapsedRealtime() + SSH_TIMEOUT_MS;
            while (!channel.isClosed() && !cancelled.getAsBoolean()
                    && android.os.SystemClock.elapsedRealtime() < deadline) {
                Thread.sleep(100);
            }
            if (cancelled.getAsBoolean()) return;
            if (!channel.isClosed() || channel.getExitStatus() != 0) {
                throw new Failure("无法启动 CloudCLI，请检查远端用户的 cloudcli.service", false);
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new Failure("CloudCLI 启动检查已中断", true);
        } catch (JSchException unavailable) {
            throw new Failure("无法通过 SSH 启动 CloudCLI", true);
        } finally {
            if (channel != null) channel.disconnect();
        }
    }

    boolean isConnected() { return session.isConnected(); }

    static void setNotificationTransport(SshTunnel tunnel) { notificationTransport = tunnel; }

    static boolean canSendNotifications(String url) {
        SshTunnel tunnel = notificationTransport;
        return tunnel != null && tunnel.url.equals(url) && tunnel.isConnected();
    }

    static boolean holdsNotificationProfile(String url) {
        SshTunnel tunnel = notificationTransport;
        return tunnel != null && tunnel.url.equals(url);
    }

    @Override public void close() { session.disconnect(); }

    private static final class PinnedHostKey implements HostKeyRepository {
        private final byte[] expected;
        private final Consumer<Stage> progress;
        private boolean rejected;
        private String presented;

        PinnedHostKey(String fingerprint, Consumer<Stage> progress) {
            expected = fingerprint.isEmpty() ? null : Base64.getDecoder().decode(fingerprint.substring("SHA256:".length()));
            this.progress = progress;
        }

        @Override public int check(String host, byte[] key) {
            try {
                progress.accept(Stage.VERIFY_HOST);
                byte[] digest = MessageDigest.getInstance("SHA-256").digest(key);
                if (expected == null) {
                    presented = "SHA256:" + Base64.getEncoder().withoutPadding().encodeToString(digest);
                    return NOT_INCLUDED;
                }
                rejected = !MessageDigest.isEqual(expected, digest);
                if (rejected) return CHANGED;
                progress.accept(Stage.AUTHENTICATE);
                return OK;
            } catch (NoSuchAlgorithmException unavailable) {
                return NOT_INCLUDED;
            }
        }

        @Override public void add(HostKey key, UserInfo ui) { }
        @Override public void remove(String host, String type) { }
        @Override public void remove(String host, String type, byte[] key) { }
        @Override public String getKnownHostsRepositoryID() { return "CloudCLI pinned SSH fingerprint"; }
        @Override public HostKey[] getHostKey() { return new HostKey[0]; }
        @Override public HostKey[] getHostKey(String host, String type) { return getHostKey(); }
    }
}
