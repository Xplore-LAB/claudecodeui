package ai.cloudcli.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.Settings;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.DigestOutputStream;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;

final class AppUpdate {
    // Use the distribution server, independent of the selected workspace and its credentials.
    private static final String BASE = LocalEndpoints.UPDATE_BASE;
    private static final int APK_LIMIT = 64 * 1024 * 1024;
    private final Activity activity;
    private boolean running;

    AppUpdate(Activity activity) { this.activity = activity; }

    void check() {
        if (BASE.isEmpty()) {
            message("尚未配置更新源", "请联系此版本的维护者获取安装包。");
            return;
        }
        run("正在检查更新…", () -> {
            PackageInfo installed = installedPackage();
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            download("latest.json", 4096, bytes);
            JSONObject manifest = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            int code = manifest.getInt("versionCode");
            String name = manifest.getString("versionName");
            String hash = manifest.getString("sha256");
            if (code < 1 || !name.matches("[0-9]+\\.[0-9]+\\.[0-9]+") || !hash.matches("[a-f0-9]{64}")) {
                throw new IOException("Invalid update manifest");
            }
            if (code <= installed.versionCode) return () -> message("当前已是最新版", "CloudCLI " + installed.versionName);
            return () -> new AlertDialog.Builder(activity).setTitle("发现新版本 " + name)
                .setMessage("当前版本 " + installed.versionName + "。下载完成后将在 Android 安装界面确认更新。")
                .setNegativeButton("稍后", null)
                .setPositiveButton("下载并安装", (dialog, which) -> requestInstall(code, name, hash))
                .show();
        });
    }

    private void requestInstall(int code, String name, String hash) {
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            new AlertDialog.Builder(activity).setTitle("允许 CloudCLI 安装更新")
                .setMessage("请在系统设置中允许来自 CloudCLI 的安装，返回后再次检查更新。")
                .setNegativeButton("取消", null)
                .setPositiveButton("打开设置", (dialog, which) -> {
                    try {
                        activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + activity.getPackageName())));
                    } catch (RuntimeException unavailable) {
                        message("无法打开安装设置", "请在 Android 设置中检查安装来源权限。");
                    }
                }).show();
            return;
        }
        run("正在下载并验证安装包…", () -> {
            File cache = activity.getCacheDir();
            File temporary = File.createTempFile("cloudcli-update-", ".apk", cache);
            try {
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                try (OutputStream output = new DigestOutputStream(new FileOutputStream(temporary), digest)) {
                    download("cloudcli-" + code + ".apk", APK_LIMIT, output);
                }
                StringBuilder actual = new StringBuilder();
                for (byte value : digest.digest()) actual.append(String.format(Locale.ROOT, "%02x", value & 0xff));
                if (!hash.contentEquals(actual)) throw new IOException("Update checksum differs");
                PackageInfo installed = installedPackage();
                PackageInfo update = activity.getPackageManager().getPackageArchiveInfo(temporary.getPath(), PackageManager.GET_SIGNATURES);
                // PackageManager verifies archive signatures. The system installer independently checks them again.
                if (update == null || !installed.packageName.equals(update.packageName)
                    || code <= installed.versionCode || update.versionCode != code || !name.equals(update.versionName)
                    || installed.signatures == null || installed.signatures.length == 0
                    || !Arrays.equals(installed.signatures, update.signatures)) {
                    throw new IOException("APK version or signature differs");
                }
                Files.move(temporary.toPath(), new File(cache, UpdateApkProvider.FILE).toPath(),
                    StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
                return this::openInstaller;
            } finally {
                temporary.delete();
            }
        });
    }

    private PackageInfo installedPackage() throws PackageManager.NameNotFoundException {
        return activity.getPackageManager().getPackageInfo(activity.getPackageName(), PackageManager.GET_SIGNATURES);
    }

    private void openInstaller() {
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW)
                .setDataAndType(UpdateApkProvider.URI, UpdateApkProvider.MIME)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
        } catch (RuntimeException unavailable) {
            message("无法打开系统安装器", "请检查安装来源权限，再试一次。");
        }
    }

    private static void download(String file, int limit, OutputStream target) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(BASE + file).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(6000);
        connection.setReadTimeout(12000);
        connection.setUseCaches(false);
        try {
            if (connection.getResponseCode() != 200 || connection.getContentLengthLong() > limit) {
                throw new IOException("Update download unavailable");
            }
            try (InputStream source = connection.getInputStream()) {
                byte[] buffer = new byte[16384];
                int size = 0;
                for (int n; (n = source.read(buffer)) != -1;) {
                    size += n;
                    if (size > limit) throw new IOException("Update exceeds size limit");
                    target.write(buffer, 0, n);
                }
                if (size == 0) throw new IOException("Empty download");
            }
        } finally {
            connection.disconnect();
        }
    }

    private interface Work { Runnable execute() throws Exception; }

    private void run(String title, Work work) {
        if (running) return;
        running = true;
        AlertDialog progress = new AlertDialog.Builder(activity).setMessage(title).setCancelable(false).show();
        new Thread(() -> {
            Runnable result;
            try {
                result = work.execute();
            } catch (Exception failure) {
                result = () -> message("更新失败", "请确认手机能访问 CloudCLI 更新服务器后重试。应用只接受与当前安装签名一致的新版。");
            }
            Runnable finish = result;
            activity.runOnUiThread(() -> {
                running = false;
                if (activity.isFinishing() || activity.isDestroyed()) return;
                progress.dismiss();
                finish.run();
            });
        }, "cloudcli-update").start();
    }

    private void message(String title, String body) {
        new AlertDialog.Builder(activity).setTitle(title).setMessage(body).setPositiveButton("确定", null).show();
    }
}
