package ai.cloudcli.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.text.InputFilter;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;
import java.util.concurrent.Executor;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Native editor for an SSH profile. Key material stays out of the WebView and profile JSON. */
final class SshServerEditor {
    interface OnSave { void accept(ServerProfiles.Profile profile); }

    private final Activity activity;
    private final SharedPreferences preferences;
    private final Executor worker;
    private final AlertDialog dialog;
    private final ServerProfiles.Profile previous;
    private final OnSave onSave;
    private final EditText name;
    private final EditText host;
    private final EditText port;
    private final EditText username;
    private final EditText fingerprint;
    private final EditText webPort;
    private final EditText webPath;
    private final EditText passphrase;
    private final android.widget.Switch passwordLogin;
    private final android.widget.Switch managed;
    private final Button chooseKey;
    private final TextView status;
    private byte[] importedKey;
    private volatile boolean closed;

    SshServerEditor(Activity activity, AlertDialog.Builder builder, Executor worker, ServerProfiles.Profile previous,
                    Runnable onPickKey, OnSave onSave) {
        this.activity = activity;
        this.worker = worker;
        this.previous = previous;
        this.onSave = onSave;
        preferences = activity.getPreferences(Activity.MODE_PRIVATE);
        ScrollView scroll = new ScrollView(builder.getContext());
        LinearLayout form = new LinearLayout(builder.getContext());
        form.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(20 * activity.getResources().getDisplayMetrics().density);
        form.setPadding(padding, padding / 2, padding, 0);
        scroll.addView(form);
        SshConnection old = previous == null ? null : previous.ssh;
        int text = InputType.TYPE_CLASS_TEXT;
        int address = text | InputType.TYPE_TEXT_VARIATION_URI;
        heading(form, "主机信息");
        name = field(form, "名称（可选）", previous == null ? "" : previous.name, text, 80);
        host = field(form, "SSH 主机名或 IP 地址", old == null ? "" : old.host, address, 255);
        LinearLayout accountRow = new LinearLayout(builder.getContext());
        form.addView(accountRow);
        LinearLayout userColumn = column(accountRow, 2);
        LinearLayout portColumn = column(accountRow, 1);
        username = field(userColumn, "SSH 用户名", old == null ? "" : old.username, address, 128);
        port = field(portColumn, "SSH 端口", old == null ? "22" : String.valueOf(old.port), InputType.TYPE_CLASS_NUMBER, 5);
        heading(form, "登录方式");
        passwordLogin = new android.widget.Switch(builder.getContext());
        passwordLogin.setText("使用 SSH 密码登录");
        passwordLogin.setChecked(old == null);
        if (previous != null) {
            try (SshCredentials saved = SshCredentials.load(preferences, previous.url)) {
                passwordLogin.setChecked(saved.usesPassword());
            } catch (Exception ignored) { }
        }
        form.addView(passwordLogin);
        chooseKey = new Button(builder.getContext());
        chooseKey.setAllCaps(false);
        chooseKey.setText(old == null ? "导入 SSH 私钥" : "更换 SSH 私钥");
        chooseKey.setOnClickListener(view -> onPickKey.run());
        Motion.pressFeedback(chooseKey);
        form.addView(chooseKey);
        passphrase = field(form, "密码或私钥口令", "", text | InputType.TYPE_TEXT_VARIATION_PASSWORD, 512);
        chooseKey.setVisibility(passwordLogin.isChecked() ? View.GONE : View.VISIBLE);
        passphrase.setHint(passwordLogin.isChecked() ? "SSH 密码" : "私钥口令（如有）");
        passwordLogin.setOnCheckedChangeListener((button, checked) -> {
            chooseKey.setVisibility(checked ? View.GONE : View.VISIBLE);
            passphrase.getText().clear();
            passphrase.setHint(checked ? "SSH 密码" : "私钥口令（如有）");
        });
        passphrase.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        passphrase.setSaveEnabled(false);
        TextView storageNote = new TextView(builder.getContext());
        storageNote.setText("SSH 凭据由 Android Keystore 加密并保存在此设备。");
        form.addView(storageNote);
        Button advancedButton = new Button(builder.getContext());
        advancedButton.setText("展开高级设置");
        advancedButton.setAllCaps(false);
        Motion.pressFeedback(advancedButton, Motion.ButtonRole.DISCLOSURE);
        form.addView(advancedButton);
        LinearLayout advanced = new LinearLayout(builder.getContext());
        advanced.setOrientation(LinearLayout.VERTICAL);
        advanced.setVisibility(View.GONE);
        form.addView(advanced);
        advancedButton.setOnClickListener(view -> {
            boolean expand = advanced.getVisibility() != View.VISIBLE;
            Motion.animateDisclosure(form);
            advanced.setVisibility(expand ? View.VISIBLE : View.GONE);
            advancedButton.setText(expand ? "收起高级设置" : "展开高级设置");
        });
        fingerprint = field(advanced, "主机指纹（可选，首次连接时核对）", old == null ? "" : old.fingerprint, address, 52);
        webPort = field(advanced, "服务器上的 CloudCLI HTTP 端口", old == null ? "8080" : String.valueOf(old.webPort), InputType.TYPE_CLASS_NUMBER, 5);
        webPath = field(advanced, "CloudCLI 路径", old == null ? "/cloudcli/" : old.webPath, address, 255);
        managed = new android.widget.Switch(builder.getContext());
        managed.setText("按需启动 CloudCLI（systemd 用户服务）");
        managed.setChecked(old == null || old.managed);
        advanced.addView(managed);
        status = new TextView(builder.getContext());
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        form.addView(status);
        dialog = builder.setTitle(old == null ? "添加 SSH 服务器" : "编辑 SSH 服务器").setView(scroll)
                .setNegativeButton("取消", null).setNeutralButton("测试连接", null)
                .setPositiveButton(old == null ? "保存并连接" : "保存", null).create();
        dialog.setOnShowListener(ignored -> {
            Motion.pressFeedback(dialog.getButton(AlertDialog.BUTTON_POSITIVE));
            Motion.pressFeedback(dialog.getButton(AlertDialog.BUTTON_NEUTRAL));
            Motion.pressFeedback(dialog.getButton(AlertDialog.BUTTON_NEGATIVE));
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> submit(false));
            dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(view -> submit(true));
        });
        dialog.setOnDismissListener(ignored -> {
            closed = true;
            if (importedKey != null) Arrays.fill(importedKey, (byte) 0);
            importedKey = null;
            passphrase.getText().clear();
        });
    }

    void show() { dialog.show(); }
    void dismiss() { dialog.dismiss(); }

    private static LinearLayout column(LinearLayout row, int weight) {
        LinearLayout column = new LinearLayout(row.getContext());
        column.setOrientation(LinearLayout.VERTICAL);
        row.addView(column, new LinearLayout.LayoutParams(0, -2, weight));
        return column;
    }

    private static void heading(LinearLayout form, String title) {
        TextView text = new TextView(form.getContext());
        text.setText(title);
        text.setTextSize(16);
        text.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        if (android.os.Build.VERSION.SDK_INT >= 28) text.setAccessibilityHeading(true);
        form.addView(text);
    }

    private static EditText field(LinearLayout form, String label, String initial, int inputType, int maxLength) {
        TextView caption = new TextView(form.getContext());
        caption.setText(label);
        EditText input = new EditText(form.getContext());
        input.setId(View.generateViewId());
        caption.setLabelFor(input.getId());
        input.setSingleLine(true);
        input.setInputType(inputType);
        input.setFilters(new InputFilter[] { new InputFilter.LengthFilter(maxLength) });
        input.setText(initial);
        form.addView(caption);
        form.addView(input);
        return input;
    }

    static Intent keyPicker() {
        return new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
    }

    void acceptKey(Uri uri) {
        if (!dialog.isShowing()) return;
        setBusy(true, "正在读取私钥…");
        worker.execute(() -> {
            byte[] key = null;
            try (InputStream input = activity.getContentResolver().openInputStream(uri);
                 ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                if (input == null) throw new IOException("Missing key");
                byte[] buffer = new byte[4096];
                try {
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        if (output.size() + count > SshCredentials.MAX_KEY_BYTES) throw new IOException("Private key too large");
                        output.write(buffer, 0, count);
                    }
                    if (output.size() == 0) throw new IOException("Empty key");
                    key = output.toByteArray();
                } finally {
                    Arrays.fill(buffer, (byte) 0);
                }
            } catch (IOException | RuntimeException ignored) { }
            byte[] loaded = key;
            activity.runOnUiThread(() -> {
                if (!dialog.isShowing() || activity.isDestroyed()) {
                    if (loaded != null) Arrays.fill(loaded, (byte) 0);
                    return;
                }
                if (loaded == null) {
                    setBusy(false, "无法读取私钥，请选择小于 64 KB 的 SSH 私钥文件");
                    return;
                }
                if (importedKey != null) Arrays.fill(importedKey, (byte) 0);
                importedKey = loaded;
                chooseKey.setText("更换已导入的私钥");
                setBusy(false, "已读取私钥，保存后加密存放在此设备上");
            });
        });
    }

    private void submit(boolean test) {
        SshConnection config;
        try {
            config = new SshConnection(host.getText().toString(), port.getText().toString(), username.getText().toString(),
                    fingerprint.getText().toString(), webPort.getText().toString(), webPath.getText().toString(), managed.isChecked());
        } catch (IllegalArgumentException invalid) {
            status.setText(invalid.getMessage());
            return;
        }
        boolean usePassword = passwordLogin.isChecked();
        if (previous == null && (usePassword ? passphrase.length() == 0 : importedKey == null)) {
            status.setText(usePassword ? "请输入 SSH 密码" : "请先导入 SSH 私钥");
            return;
        }
        String url = previous != null && config.sameDestination(previous.ssh) ? previous.url : config.newLocalUrl();
        ServerProfiles.Profile profile = new ServerProfiles.Profile(url, name.getText().toString().trim(), "", config);
        byte[] key = usePassword ? (passphrase.length() == 0 ? null : new byte[0])
                : importedKey == null ? null : importedKey.clone();
        byte[] password = passphrase.getText().toString().getBytes(UTF_8);
        setBusy(true, test ? "正在测试 SSH 连接…" : "正在保存 SSH 凭据…");
        worker.execute(() -> {
            String error = null;
            try {
                if (key != null) {
                    try (SshCredentials credentials = new SshCredentials(key, password)) {
                        useCredentials(credentials, profile, test);
                    }
                } else {
                    try (SshCredentials saved = SshCredentials.load(preferences, previous.url);
                         SshCredentials credentials = new SshCredentials(saved.privateKey, password.length == 0 ? saved.passphrase : password)) {
                        if (saved.usesPassword() != usePassword) {
                            throw new IOException(usePassword ? "请输入 SSH 密码" : "请先导入 SSH 私钥");
                        }
                        useCredentials(credentials, profile, test);
                    }
                }
            } catch (SshTunnel.HostTrustRequired unverified) {
                activity.runOnUiThread(() -> confirmTestFingerprint(unverified.fingerprint));
                return;
            } catch (IOException invalid) {
                error = invalid.getMessage();
            } catch (Exception unavailable) {
                error = "无法保存 SSH 密钥，请重新导入私钥";
            } finally {
                Arrays.fill(password, (byte) 0);
            }
            String result = error;
            activity.runOnUiThread(() -> {
                if (!dialog.isShowing() || activity.isDestroyed()) {
                    if (!test && result == null && (previous == null || !previous.url.equals(profile.url))) SshCredentials.remove(preferences, profile.url);
                    return;
                }
                if (result != null) {
                    setBusy(false, result);
                    return;
                }
                if (test) {
                    setBusy(false, "连接成功，可以保存主机");
                    return;
                }
                onSave.accept(profile);
                dialog.dismiss();
            });
        });
    }

    private void useCredentials(SshCredentials credentials, ServerProfiles.Profile profile, boolean test) throws Exception {
        if (!test) {
            if (!credentials.usesPassword()) SshTunnel.validateKey(credentials);
            credentials.save(preferences, profile.url);
            return;
        }
        if (closed) return;
        try (SshTunnel tunnel = SshTunnel.connect(profile.ssh.newLocalUrl(), profile.ssh, credentials, this::reportProgress)) {
            ServerHealth.Result health = tunnel.awaitWorkspace(profile.ssh.managed, () -> closed, this::reportProgress);
            if (!health.online) throw new IOException("CloudCLI 检查失败 · " + health.label);
        }
    }

    private void reportProgress(SshTunnel.Stage stage) {
        activity.runOnUiThread(() -> {
            if (!closed) status.setText(stage.label);
        });
    }

    private void confirmTestFingerprint(String pin) {
        if (closed || activity.isDestroyed()) return;
        setBusy(false, "请先核对 SSH 主机指纹");
        new AlertDialog.Builder(dialog.getContext())
                .setTitle("信任此 SSH 主机？")
                .setMessage(pin + "\n\n请与服务器的 SSH 主机指纹核对。")
                .setNegativeButton("取消", null)
                .setPositiveButton("信任并测试", (prompt, which) -> {
                    fingerprint.setText(pin);
                    submit(true);
                }).show();
    }

    private void setBusy(boolean busy, String message) {
        dialog.setCancelable(!busy);
        dialog.setCanceledOnTouchOutside(!busy);
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(!busy);
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(!busy);
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setEnabled(!busy);
        chooseKey.setEnabled(!busy);
        passwordLogin.setEnabled(!busy);
        for (View field : new View[] {name, host, port, username, fingerprint, webPort, webPath, passphrase, managed}) {
            field.setEnabled(!busy);
        }
        status.setText(message);
    }
}
