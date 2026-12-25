package ai.cloudcli.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.app.NotificationManager;
import android.content.pm.PackageManager;
import android.content.SharedPreferences;
import java.util.UUID;
import android.speech.RecognizerIntent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.view.Gravity;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;
import org.json.JSONException;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextUtils;
import android.text.format.Formatter;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.webkit.*;
import android.widget.*;

/** Mobile client for a user-selected CloudCLI server; agent processes stay on that server. */
public final class MainActivity extends Activity {
    private static final int CONNECTION_SCREEN = 0;
    private static final int WORKSPACE_SCREEN = 1;
    private static final int FILE_PICKER = 41;
    private static final int SPEECH_INPUT = 42;
    private static final int NOTIFICATION_PERMISSION = 43;
    private static final int SSH_KEY_PICKER = 44;
    private static final int SAVE_WORKSPACE_FILE = 45;
    private static final long[] SSH_RETRY_DELAYS = {0, 1_000, 2_000, 4_000, 8_000};
    private static final long SSH_MONITOR_INTERVAL = 1_500;

    private enum SshIntent { OPEN, TEST, RECOVER }

    private static final class SshRequest {
        ServerProfiles.Profile profile;
        final SshIntent intent;
        boolean reload;
        final String tunnelUrl;
        volatile boolean cancelled;
        String status = SshTunnel.Stage.CONNECT.label;
        int attempt;
        boolean showWorkspace;
        AlertDialog trustDialog;
        Runnable retry;

        SshRequest(ServerProfiles.Profile profile, SshIntent intent, boolean reload) {
            this.profile = profile;
            this.intent = intent;
            this.reload = reload;
            tunnelUrl = intent == SshIntent.TEST ? profile.ssh.newLocalUrl() : profile.url;
            showWorkspace = intent == SshIntent.OPEN;
        }
    }
    private String notificationPermissionPage;
    private String speechRequestId;
    private String speechPageUrl;
    private TextView connectionLabel;
    private boolean dark;
    private int foreground;
    private int muted;
    private int accent;
    private int outline;
    private WebView web;
    private ViewAnimator screens;
    private LinearLayout workspaceScreen;
    private ScrollView serverPicker;
    private LinearLayout serverList;
    private LinearLayout toolbar;
    private ServerProfiles serverProfiles;
    private String serverUrl;
    private SshServerEditor sshEditor;
    private SshTunnel sshTunnel;
    private Button serverBrowserButton;
    private android.app.Dialog serverBrowserDialog;
    private SshRequest sshRequest;
    private LinearLayout sshBanner;
    private TextView sshBannerStatus;
    private Button sshRetryButton;
    private String sshInterruptedPage;
    private String pendingNotificationUrl;
    private String unavailablePage;
    private boolean openingWorkspace;
    private int workspaceNavigation;
    private String lastWorkspaceLocation;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Runnable sshMonitor = this::watchSshTunnel;
    private final Runnable downloadMonitor = this::updateWorkspaceDownloadProgress;
    private ValueCallback<Uri[]> files;
    private WorkspaceDownload pendingDownload;
    private WorkspaceDownload activeDownload;
    private LinearLayout downloadBanner;
    private TextView downloadFilename;
    private TextView downloadStatus;
    private ProgressBar downloadProgress;
    private long lastDownloadSample;
    private long lastDownloadBytes;
    private final ExecutorService healthWorkers = Executors.newFixedThreadPool(3);
    private final ExecutorService sshWorkers = Executors.newFixedThreadPool(2);
    private android.app.Dialog pdfCitationDialog;
    private final ExecutorService downloadWorker = Executors.newSingleThreadExecutor();
    private final Map<String, ServerHealth.Result> serverHealth = new HashMap<>();
    private final Map<String, Object> checkingServers = new HashMap<>();
    private final Map<String, HostSnapshot> snapshots = new HashMap<>();
    private static final HostSnapshot.Sample PENDING_METRICS = new HostSnapshot.Sample(new JSONObject());
    private final Map<String, HostSnapshot.Sample> resourceStatus = new HashMap<>();
    private final Map<String, TextView> checkTimes = new HashMap<>();
    private final Map<String, LinearLayout> detailLabels = new HashMap<>();
    private final Map<String, LinearLayout> resourceLabels = new HashMap<>();
    private final Map<String, TextView> healthLabels = new HashMap<>();
    private final Map<String, Button> testButtons = new HashMap<>();

    @Override public void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        screens = new ViewAnimator(this);
        LinearLayout connectionScreen = new LinearLayout(this);
        connectionScreen.setOrientation(LinearLayout.VERTICAL);
        workspaceScreen = new LinearLayout(this);
        workspaceScreen.setOrientation(LinearLayout.VERTICAL);
        screens.addView(connectionScreen, new FrameLayout.LayoutParams(-1, -1));
        screens.addView(workspaceScreen, new FrameLayout.LayoutParams(-1, -1));
        screens.setDisplayedChild(CONNECTION_SCREEN);
        setContentView(screens);
        dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int surface = Color.parseColor(dark ? "#141622" : "#F5F6FA");
        foreground = Color.parseColor(dark ? "#F2F1FA" : "#20233A");
        muted = Color.parseColor(dark ? "#B2B6CC" : "#62677E");
        accent = Color.parseColor(dark ? "#BCB4FF" : "#5346B7");
        outline = Color.parseColor(dark ? "#34374B" : "#DFE2EC");
        screens.setBackgroundColor(surface);
        getWindow().setStatusBarColor(surface);
        getWindow().setNavigationBarColor(surface);
        getWindow().getDecorView().setSystemUiVisibility(dark ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        toolbar = new LinearLayout(this);
        toolbar.setGravity(Gravity.CENTER_VERTICAL);
        toolbar.setPadding(dp(16), 0, dp(8), 0);
        TextView mark = new TextView(this);
        mark.setText("C");
        mark.setTextSize(20);
        mark.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        mark.setGravity(Gravity.CENTER);
        mark.setTextColor(dark ? Color.parseColor("#211C3B") : Color.WHITE);
        mark.setBackground(rounded(accent, 11));
        toolbar.addView(mark, new LinearLayout.LayoutParams(dp(34), dp(34)));
        LinearLayout brand = new LinearLayout(this);
        brand.setOrientation(LinearLayout.VERTICAL);
        brand.setPadding(dp(10), 0, 0, 0);
        TextView name = new TextView(this);
        name.setText("CloudCLI");
        name.setTextSize(16);
        name.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        name.setTextColor(foreground);
        brand.addView(name);
        connectionLabel = new TextView(this);
        connectionLabel.setTextSize(11);
        connectionLabel.setTextColor(muted);
        connectionLabel.setSingleLine(true);
        connectionLabel.setVisibility(View.GONE);
        brand.addView(connectionLabel);
        toolbar.addView(brand, new LinearLayout.LayoutParams(0, -2, 1));
        TextView menu = new TextView(this);
        menu.setText("⋯");
        menu.setTextSize(28);
        menu.setTextColor(foreground);
        menu.setGravity(Gravity.CENTER);
        menu.setContentDescription("更多选项");
        menu.setBackground(touchSurface(Color.TRANSPARENT, 14));
        Motion.pressFeedback(menu, Motion.ButtonRole.ICON);
        menu.setOnClickListener(v -> {
            PopupMenu popup = new PopupMenu(this, menu);
            if (!serverUrl.isEmpty()) {
                popup.getMenu().add("返回工作台").setOnMenuItemClickListener(item -> { returnToWorkspace(false); return true; });
                popup.getMenu().add("刷新当前服务器").setOnMenuItemClickListener(item -> {
                    returnToWorkspace(true);
                    return true;
                });
            }
            popup.getMenu().add("添加服务器").setOnMenuItemClickListener(item -> { showServerEditor(null); return true; });
            popup.getMenu().add("检查更新").setOnMenuItemClickListener(item -> { appUpdate.check(); return true; });
            popup.show();
        });
        toolbar.addView(menu, new LinearLayout.LayoutParams(dp(48), dp(48)));
        connectionScreen.addView(toolbar, new LinearLayout.LayoutParams(-1, dp(58)));
        serverPicker = new ScrollView(this);
        serverPicker.setFillViewport(true);
        LinearLayout setup = new LinearLayout(this);
        setup.setOrientation(LinearLayout.VERTICAL);
        setup.setPadding(dp(16), dp(10), dp(16), dp(24));
        LinearLayout heading = new LinearLayout(this);
        heading.setGravity(Gravity.CENTER_VERTICAL);
        setup.addView(heading);
        TextView title = new TextView(this);
        title.setText("我的服务器");
        title.setTextSize(25);
        title.setTextColor(foreground);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        heading.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        Button add = serverAction("＋ 添加", "添加服务器");
        add.setOnClickListener(v -> showServerEditor(null));
        heading.addView(add);
        serverList = new LinearLayout(this);
        serverList.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams listLayout = new LinearLayout.LayoutParams(-1, -2);
        listLayout.setMargins(0, dp(12), 0, 0);
        setup.addView(serverList, listLayout);
        serverPicker.addView(setup);
        connectionScreen.addView(serverPicker, new LinearLayout.LayoutParams(-1, 0, 1));
        createSshBanner();
        createWorkspaceDownloadBanner();
        serverBrowserButton = serverAction("服务器浏览器", "打开服务器浏览器");
        serverBrowserButton.setVisibility(View.GONE);
        serverBrowserButton.setOnClickListener(v -> showServerBrowser());
        workspaceScreen.addView(serverBrowserButton, new LinearLayout.LayoutParams(-1, dp(44)));
        serverProfiles = new ServerProfiles(getPreferences(MODE_PRIVATE));
        serverUrl = serverProfiles.selectedUrl();
        createWorkspaceView();
        showServerPicker(false);
        openNotification(getIntent());
    }

    private final AppUpdate appUpdate = new AppUpdate(this);

    private void showServerBrowser() {
        SshTunnel tunnel = sshTunnel;
        if (tunnel == null || !tunnel.isConnected() || serverBrowserDialog != null) return;

        android.app.Dialog dialog = new android.app.Dialog(this, android.R.style.Theme_Material_Light_NoActionBar);
        serverBrowserDialog = dialog;
        LinearLayout screen = new LinearLayout(this);
        screen.setOrientation(LinearLayout.VERTICAL);
        screen.setBackgroundColor(getWindow().getStatusBarColor());
        Button close = serverAction("返回工作台", "关闭服务器浏览器并返回工作台");
        close.setOnClickListener(v -> dialog.dismiss());
        screen.addView(close, new LinearLayout.LayoutParams(-1, dp(48)));
        TextView status = new TextView(this);
        status.setTextColor(foreground);
        status.setGravity(Gravity.CENTER);
        status.setText("正在通过 SSH 打开服务器浏览器…");
        screen.addView(status, new LinearLayout.LayoutParams(-1, dp(56)));

        WebView browser = new WebView(this);
        browser.setVisibility(View.GONE);
        browser.getSettings().setJavaScriptEnabled(true);
        browser.getSettings().setDomStorageEnabled(true);
        browser.getSettings().setAllowFileAccess(false);
        browser.getSettings().setAllowContentAccess(false);
        screen.addView(browser, new LinearLayout.LayoutParams(-1, 0, 1));
        dialog.setContentView(screen);
        int[] forwardedPort = {0};
        dialog.setOnDismissListener(ignored -> {
            serverBrowserDialog = null;
            screen.removeView(browser);
            browser.destroy();
            if (forwardedPort[0] != 0) tunnel.closeBrowserForward(forwardedPort[0]);
        });
        dialog.show();

        sshWorkers.execute(() -> {
            try {
                int port = tunnel.openBrowserForward();
                runOnUiThread(() -> {
                    if (serverBrowserDialog != dialog || !dialog.isShowing() || sshTunnel != tunnel) {
                        tunnel.closeBrowserForward(port);
                        return;
                    }
                    forwardedPort[0] = port;
                    browser.setWebViewClient(new WebViewClient() {
                        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                            Uri target = request.getUrl();
                            return !"http".equals(target.getScheme()) || !"127.0.0.1".equals(target.getHost())
                                    || target.getPort() != port;
                        }

                        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                            if (serverBrowserDialog == dialog) dialog.dismiss();
                            return true;
                        }

                        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                            if (!request.isForMainFrame()) return;
                            browser.setVisibility(View.GONE);
                            status.setText("服务器浏览器页面加载失败，关闭后可重试");
                            status.setVisibility(View.VISIBLE);
                        }
                    });
                    status.setVisibility(View.GONE);
                    browser.setVisibility(View.VISIBLE);
                    browser.loadUrl("http://127.0.0.1:" + port + "/vnc.html?autoconnect=1&resize=scale");
                });
            } catch (SshTunnel.Failure failure) {
                runOnUiThread(() -> {
                    if (serverBrowserDialog == dialog && dialog.isShowing()) status.setText(failure.getMessage());
                });
            }
        });
    }

    private void closeServerBrowser() {
        serverBrowserButton.setVisibility(View.GONE);
        if (serverBrowserDialog != null) serverBrowserDialog.dismiss();
    }

    private void createWorkspaceView() {
        web = new WebView(this);
        workspaceScreen.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        WebSettings config = web.getSettings();
        config.setJavaScriptEnabled(true);
        config.setUserAgentString(config.getUserAgentString() + " CloudCLIAndroid/0.9.0");
        config.setDomStorageEnabled(true);
        config.setAllowFileAccess(false);
        config.setAllowContentAccess(true);
        config.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        config.setSupportZoom(true);
        config.setBuiltInZoomControls(true);
        config.setDisplayZoomControls(false);
        CookieManager.getInstance().setAcceptCookie(true);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (view != web || serverUrl.isEmpty()) return true;
                Uri uri = request.getUrl();
                if (sameOrigin(Uri.parse(serverUrl), uri)) return false;
                if (!request.isForMainFrame() && isCpolarSite(uri)) return false;
                if (request.isForMainFrame() && request.hasGesture() && PdfCitation.matches(uri)) {
                    if (pdfCitationDialog != null) pdfCitationDialog.dismiss();
                    pdfCitationDialog = PdfCitation.open(MainActivity.this, uri, downloadWorker);
                    return true;
                }
                // External sites use the browser, retaining the server's authenticated WebView.
                if (request.isForMainFrame() && ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme()))) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (ActivityNotFoundException e) { toast("没有可打开链接的浏览器"); }
                }
                return true;
            }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view != web) return true;
                String route = lastWorkspaceLocation;
                discardWorkspaceView(false);
                createWorkspaceView();
                // Offer a retry without reopening the PDF that caused the renderer to exit.
                unavailablePage = route != null && !serverUrl.isEmpty()
                        && withinWorkspace(Uri.parse(serverUrl), Uri.parse(route)) ? route : null;
                showServerPicker();
                showConnectionLabel("工作台预览已中断，点击打开工作台重试");
                return true;
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (view != web || !request.isForMainFrame()) return;
                if (view.getSettings().getBlockNetworkLoads()) return;
                showUnavailableWorkspace(request.getUrl().toString(), true);
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (view == web && openingWorkspace && request.isForMainFrame() && response.getStatusCode() >= 500) {
                    showUnavailableWorkspace(request.getUrl().toString(), false);
                }
            }

            @Override public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                if (view == web && trustedWorkspacePage(url)) lastWorkspaceLocation = url;
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (view != web || !trustedWorkspacePage(url) || !url.equals(view.getUrl())) return;
                lastWorkspaceLocation = url;
                int navigation = workspaceNavigation;
                // Older service workers synthesize a successful HTML response for failed navigation.
                view.evaluateJavascript(
                    "(function () { var body = document.body; if (!body || body.children.length !== 2) return false;"
                    + " var heading = body.children[0], detail = body.children[1];"
                    + " return heading.tagName === 'H1' && heading.textContent === 'Offline'"
                    + " && detail.tagName === 'P' && detail.textContent === 'Please check your connection.'; })()",
                    result -> {
                        if (view != web || navigation != workspaceNavigation || !url.equals(view.getUrl())) return;
                        if ("true".equals(result)) {
                            showUnavailableWorkspace(url, true);
                        } else if (openingWorkspace && "false".equals(result)) {
                            openingWorkspace = false;
                            showWorkspace();
                        }
                    });
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsPrompt(WebView view, String url, String message, String value, JsPromptResult result) {
                if ("cloudcli:download".equals(message)) {
                    boolean started = view == web && trustedWorkspacePage(url) && chooseWorkspaceDownload(value);
                    result.confirm(started ? "started" : "failed");
                    return true;
                }
                if ("cloudcli:servers".equals(message)) {
                    if (view == web && trustedWorkspacePage(url)) {
                        result.confirm("opened");
                        showServerPicker();
                    } else result.confirm("unavailable");
                    return true;
                }
                if ("cloudcli:recent-session".equals(message)) {
                    if (view == web && trustedWorkspacePage(url)) {
                        try {
                            if (value != null && value.length() <= 4096) {
                                JSONObject recent = new JSONObject(value);
                                if (recent.has("title")) {
                                    String title = recent.isNull("title") ? "" : recent.optString("title")
                                            .replaceAll("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]+", " ").trim();
                                    if (title.isEmpty()) clearSample(serverUrl);
                                    serverProfiles.setRecentSession(serverUrl, title.substring(0, Math.min(title.length(), 160)));
                                }
                            }
                        } catch (JSONException ignored) {
                            // An invalid message does not affect the server profile or its WebView.
                        }
                    }
                    result.confirm("");
                    return true;
                }
                if ("cloudcli:notifications".equals(message)) {
                    try {
                        if (view != web || !trustedWorkspacePage(url)) throw new IllegalStateException("Notification request is outside the selected server.");
                        JSONObject request = new JSONObject(value);
                        String action = request.optString("action", "status");
                        SharedPreferences prefs = NotificationService.preferences(MainActivity.this);
                        if ("stop".equals(action)) NotificationService.disable(MainActivity.this);
                        else if ("settings".equals(action)) startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName()));
                        else if ("permission".equals(action) && !notificationPermissionGranted()) {
                            if (Build.VERSION.SDK_INT >= 33) {
                                notificationPermissionPage = view.getUrl();
                                prefs.edit().putBoolean("asked", true).apply();
                                requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, NOTIFICATION_PERMISSION);
                                result.confirm(notificationState().put("pending", true).toString());
                                return true;
                            }
                        } else if ("start".equals(action) || "sync".equals(action)) {
                            boolean enabled = "start".equals(action) || prefs.getBoolean("enabled", false);
                            String account = request.optString("accountId", prefs.getString("accountId", ""));
                            if (!enabled) prefs.edit().putString("accountId", account).apply();
                            else {
                                if (!notificationPermissionGranted()) throw new IllegalStateException("Allow Android notifications in system settings first.");
                                String token = request.optString("token", "");
                                if ("null".equals(token)) token = "";
                                String cookie = CookieManager.getInstance().getCookie(serverUrl);
                                if (token.isEmpty() && (cookie == null || cookie.isEmpty())) throw new IllegalStateException("Sign in before enabling notifications.");
                                SharedPreferences.Editor editor = prefs.edit();
                                if (!serverUrl.equals(prefs.getString("server", "")) || !account.equals(prefs.getString("accountId", ""))) editor.remove("cursor");
                                if ("start".equals(action) && request.has("cursor")) editor.putLong("cursor", request.getLong("cursor"));
                                editor.putString("server", serverUrl).putString("accountId", account).putString("token", token)
                                    .putString("cookie", cookie == null ? "" : cookie).putBoolean("enabled", true)
                                    .putBoolean("sshTransport", sshTunnel != null).commit();
                                try { startForegroundService(new Intent(MainActivity.this, NotificationService.class)); }
                                catch (Exception cause) { NotificationService.disable(MainActivity.this); throw cause; }
                            }
                        }
                        result.confirm(notificationState().toString());
                    } catch (Exception cause) {
                        JSONObject failed = new JSONObject();
                        try { failed.put("error", cause.getMessage() == null ? "Notification setup failed" : cause.getMessage()); } catch (Exception ignored) { }
                        result.confirm(failed.toString());
                    }
                    return true;
                }
                if (!"cloudcli:dictate".equals(message)) return super.onJsPrompt(view, url, message, value, result);
                // Only the selected server in the current page can open system dictation.
                if (view != web || !trustedWorkspacePage(url) || speechRequestId != null) {
                    result.confirm("unavailable");
                    return true;
                }
                try {
                    JSONObject request = new JSONObject(value);
                    String id = request.getString("id");
                    String language = request.optString("language", "zh-CN");
                    if (id.length() > 100 || !language.matches("[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*")) {
                        result.confirm("unavailable");
                        return true;
                    }
                    Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
                    intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                    intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "说出你的想法，识别后可编辑再发送");
                    speechRequestId = id;
                    speechPageUrl = view.getUrl();
                    startActivityForResult(intent, SPEECH_INPUT);
                    result.confirm("started");
                } catch (Exception error) {
                    speechRequestId = null;
                    speechPageUrl = null;
                    result.confirm("unavailable");
                }
                return true;
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (view != web) return false;
                if (files != null) files.onReceiveValue(null);
                files = callback;
                boolean multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                String[] accept = params.getAcceptTypes();
                boolean photos = accept.length == 1 && "image/*".equals(accept[0]);
                if (photos && !params.isCaptureEnabled() && showPhotoPicker(multiple)) return true;
                try {
                    Intent picker = params.createIntent();
                    picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
                    startActivityForResult(picker, FILE_PICKER);
                } catch (ActivityNotFoundException e) {
                    files.onReceiveValue(null);
                    files = null;
                    toast("没有可用的文件选择器");
                }
                return true;
            }
        });
    }

    private boolean chooseWorkspaceDownload(String value) {
        if (pendingDownload != null) return false;
        try {
            JSONObject request = new JSONObject(value);
            Uri selected = Uri.parse(serverUrl);
            Uri endpoint = Uri.parse(request.getString("url"));
            if (!withinWorkspace(selected, endpoint) || endpoint.getUserInfo() != null || endpoint.getFragment() != null) {
                return false;
            }
            String base = selected.getPath() == null ? "/" : selected.getPath();
            if (!base.endsWith("/")) base += "/";
            String path = endpoint.getPath();
            if (path == null || !path.startsWith(base)
                || !path.substring(base.length()).matches("api/file-tree/projects/[^/]+/files/content")) return false;
            String token = request.isNull("token") ? "" : request.optString("token");
            if (!token.isEmpty() && !token.matches("[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+")) return false;
            pendingDownload = new WorkspaceDownload(endpoint, token);
            Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(pendingDownload.mimeType)
                .putExtra(Intent.EXTRA_TITLE, pendingDownload.filename);
            startActivityForResult(picker, SAVE_WORKSPACE_FILE);
            return true;
        } catch (Exception failed) {
            pendingDownload = null;
            return false;
        }
    }

    private void showSavedWorkspaceFile(Uri destination, String filename, String mimeType) {
        if (isFinishing() || isDestroyed()) return;
        new AlertDialog.Builder(this)
            .setTitle("文件已保存到本机")
            .setMessage(filename)
            .setNegativeButton("完成", null)
            .setPositiveButton("用本地应用打开", (dialog, button) -> {
                Intent view = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(destination, mimeType)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                view.setClipData(ClipData.newRawUri(filename, destination));
                try {
                    startActivity(Intent.createChooser(view, "选择用于打开文件的应用"));
                } catch (ActivityNotFoundException | SecurityException unavailable) {
                    toast("无法打开文件。文件已保存，可从文件管理器查看。");
                }
            })
            .show();
    }

    private void createWorkspaceDownloadBanner() {
        downloadBanner = new LinearLayout(this);
        downloadBanner.setOrientation(LinearLayout.VERTICAL);
        downloadBanner.setPadding(dp(12), dp(8), dp(12), dp(8));
        downloadBanner.setBackgroundColor(Color.parseColor(dark ? "#222D3C" : "#EAF2FF"));
        downloadFilename = new TextView(this);
        downloadFilename.setTextColor(foreground);
        downloadFilename.setSingleLine();
        downloadFilename.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        downloadBanner.addView(downloadFilename);
        downloadProgress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        downloadProgress.setMax(100);
        downloadProgress.setProgressTintList(ColorStateList.valueOf(accent));
        downloadProgress.setIndeterminateTintList(ColorStateList.valueOf(accent));
        downloadBanner.addView(downloadProgress, new LinearLayout.LayoutParams(-1, -2));
        downloadStatus = new TextView(this);
        downloadStatus.setTextColor(muted);
        downloadStatus.setTextSize(13);
        downloadBanner.addView(downloadStatus);
        downloadBanner.setVisibility(View.GONE);
        workspaceScreen.addView(downloadBanner);
    }

    private void startWorkspaceDownloadProgress(WorkspaceDownload download) {
        if (isFinishing() || isDestroyed()) return;
        activeDownload = download;
        lastDownloadSample = SystemClock.elapsedRealtime();
        lastDownloadBytes = 0;
        downloadFilename.setText("正在下载 · " + download.filename);
        downloadProgress.setIndeterminate(true);
        downloadStatus.setText("正在连接…");
        downloadBanner.setVisibility(View.VISIBLE);
        mainHandler.postDelayed(downloadMonitor, 500);
    }

    private void updateWorkspaceDownloadProgress() {
        if (activeDownload == null) return;
        long now = SystemClock.elapsedRealtime();
        long received = activeDownload.receivedBytes;
        long total = activeDownload.totalBytes;
        long speed = Math.round((received - lastDownloadBytes) * 1000.0 / Math.max(1, now - lastDownloadSample));
        lastDownloadSample = now;
        lastDownloadBytes = received;
        String transferred = Formatter.formatShortFileSize(this, received);
        downloadProgress.setIndeterminate(total <= 0);
        if (total > 0) {
            int percent = (int) Math.min(100, 100.0 * received / total);
            downloadProgress.setProgress(percent);
            transferred = percent + "% · " + transferred + " / " + Formatter.formatShortFileSize(this, total);
        }
        downloadStatus.setText(transferred + " · 下载网速 " + Formatter.formatShortFileSize(this, speed) + "/s");
        mainHandler.postDelayed(downloadMonitor, 500);
    }

    private void clearWorkspaceDownloadProgress() {
        mainHandler.removeCallbacks(downloadMonitor);
        activeDownload = null;
        downloadBanner.setVisibility(View.GONE);
    }

    private boolean showPhotoPicker(boolean multiple) {
        Intent picker = new Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*");
        if (multiple) {
            int limit = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? Math.min(10, MediaStore.getPickImagesMaxLimit()) : 10;
            picker.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, limit);
        }
        try {
            startActivityForResult(picker, FILE_PICKER);
            return true;
        } catch (ActivityNotFoundException unavailable) {
            // Devices without the system photo picker may have a gallery app.
        }

        Intent gallery = new Intent(Intent.ACTION_PICK).setType("image/*");
        gallery.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        try {
            startActivityForResult(gallery, FILE_PICKER);
            return true;
        } catch (ActivityNotFoundException unavailable) {
            return false;
        }
    }

    private boolean notificationPermissionGranted() {
        return (Build.VERSION.SDK_INT < 33 || checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED)
            && getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    private JSONObject notificationState() throws Exception {
        SharedPreferences prefs = NotificationService.preferences(this);
        String device = prefs.getString("deviceId", "");
        if (device.isEmpty()) { device = "android-" + UUID.randomUUID(); prefs.edit().putString("deviceId", device).apply(); }
        String permission = notificationPermissionGranted() ? "granted" : prefs.getBoolean("asked", false) || Build.VERSION.SDK_INT < 33 ? "denied" : "default";
        return new JSONObject().put("supported", true).put("deviceId", device).put("permission", permission)
            .put("enabled", prefs.getBoolean("enabled", false) && notificationPermissionGranted());
    }

    private boolean trustedWorkspacePage(String url) {
        if (url == null || serverUrl.isEmpty() || web.getUrl() == null) return false;
        ServerProfiles.Profile active = serverProfiles.get(serverUrl);
        if (active != null && active.ssh != null && !hasSshTunnel(serverUrl)) return false;
        Uri selected = Uri.parse(serverUrl);
        return withinWorkspace(selected, Uri.parse(url)) && withinWorkspace(selected, Uri.parse(web.getUrl()));
    }

    private static boolean withinWorkspace(Uri selected, Uri page) {
        String base = selected.getPath() == null ? "/" : selected.getPath();
        if (!base.endsWith("/")) base += "/";
        String path = page.getPath() == null ? "/" : page.getPath();
        return sameOrigin(selected, page) && (path.startsWith(base) || (path + "/").equals(base));
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != NOTIFICATION_PERMISSION) return;
        String page = notificationPermissionPage;
        notificationPermissionPage = null;
        if (page == null || !page.equals(web.getUrl()) || !trustedWorkspacePage(page)) return;
        try { web.evaluateJavascript("window.dispatchEvent(new CustomEvent('cloudcli:notification-permission',{detail:" + notificationState().toString() + "}))", null); }
        catch (Exception ignored) { }
    }

    private void openNotification(Intent intent) {
        if (intent == null || serverUrl.isEmpty()) return;
        String notificationServer = intent.getStringExtra("notificationServer");
        if (notificationServer == null || !serverUrl.equals(ServerProfiles.normalizeUrl(notificationServer))) return;
        String session = intent.getStringExtra("notificationSession");
        String target = serverUrl.endsWith("/") ? serverUrl : serverUrl + "/";
        if (session != null && !session.isEmpty()) target += "session/" + Uri.encode(session);
        ServerProfiles.Profile active = serverProfiles.get(serverUrl);
        if (active != null && active.ssh != null && !hasSshTunnel(serverUrl)) {
            pendingNotificationUrl = target;
            openServer(active);
            return;
        }
        loadWorkspace(target, true);
    }

    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); setIntent(intent); openNotification(intent); }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(dp(radius));
        return background;
    }
    private RippleDrawable touchSurface(int color, int radius) {
        return new RippleDrawable(ColorStateList.valueOf(dark ? 0x28ffffff : 0x241b1646),
                rounded(color, radius), rounded(Color.WHITE, radius));
    }

    private boolean isWorkspaceVisible() {
        return screens.getDisplayedChild() == WORKSPACE_SCREEN;
    }

    private static int port(Uri uri) {
        return uri.getPort() != -1 ? uri.getPort() : ("https".equals(uri.getScheme()) ? 443 : 80);
    }
    private static boolean isCpolarSite(Uri uri) {
        if (!"https".equals(uri.getScheme()) || port(uri) != 443 || uri.getUserInfo() != null) return false;
        String host = uri.getHost();
        if (host == null) return false;
        // Match the HTTPS sites in CloudCLI's directory without accepting other public tunnels.
        for (String allowed : LocalEndpoints.SITES) {
            if (allowed.equalsIgnoreCase(host)) return true;
        }
        return false;
    }
    private static boolean sameOrigin(Uri a, Uri b) {
        return a.getScheme() != null && a.getScheme().equals(b.getScheme())
            && a.getHost() != null && a.getHost().equalsIgnoreCase(b.getHost()) && port(a) == port(b);
    }
    private void loadWorkspace(String url, boolean revealWorkspace) {
        boolean showConnectionProgress = revealWorkspace && !isWorkspaceVisible();
        if (showConnectionProgress) {
            showServerPicker(false);
            ServerProfiles.Profile profile = serverProfiles.get(serverUrl);
            showConnectionLabel(profile != null && profile.ssh != null
                    ? "SSH 已连通 · 正在打开工作台…" : "正在打开工作台…");
        }
        openingWorkspace = showConnectionProgress;
        workspaceNavigation++;
        web.loadUrl(url);
    }

    private void showUnavailableWorkspace(String url, boolean recoverTransport) {
        ServerProfiles.Profile current = serverProfiles.get(serverUrl);
        if (current == null || !withinWorkspace(Uri.parse(current.url), Uri.parse(url))) return;
        openingWorkspace = false;
        unavailablePage = url;
        showServerPicker();
        if (recoverTransport && current.ssh != null) {
            sshInterruptedPage = url;
            recoverSshWorkspace(current);
            if (isSshRequestFor(current.url) && sshRequest.intent == SshIntent.RECOVER) {
                sshRequest.showWorkspace = true;
            }
        }
    }

    private void showServerPicker() {
        showServerPicker(true);
    }

    private void showServerPicker(boolean refresh) {
        openingWorkspace = false;
        workspaceNavigation++;
        View focused = getCurrentFocus();
        if (focused != null) {
            ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE))
                .hideSoftInputFromWindow(focused.getWindowToken(), 0);
        }
        ServerProfiles.Profile current = serverProfiles.get(serverUrl);
        showConnectionLabel(current == null || unavailablePage == null ? "" : "工作台暂时无法连接 · " + current.label());
        renderServerList(refresh);
        Motion.showScreen(screens, CONNECTION_SCREEN);
        sshBanner.setVisibility(View.GONE);
    }

    private void showWorkspace() {
        Motion.showScreen(screens, WORKSPACE_SCREEN);
        updateSshBanner();
    }

    private void createSshBanner() {
        sshBanner = new LinearLayout(this);
        sshBanner.setGravity(Gravity.CENTER_VERTICAL);
        sshBanner.setPadding(dp(12), dp(4), dp(6), dp(4));
        sshBanner.setBackgroundColor(Color.parseColor(dark ? "#222D3C" : "#EAF2FF"));
        sshBannerStatus = new TextView(this);
        sshBannerStatus.setTextColor(foreground);
        sshBannerStatus.setTextSize(13);
        sshBannerStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        sshBanner.addView(sshBannerStatus, new LinearLayout.LayoutParams(0, -2, 1));
        sshRetryButton = serverAction("重试", "重试 SSH 连接");
        sshRetryButton.setOnClickListener(view -> returnToWorkspace(false));
        sshBanner.addView(sshRetryButton);
        Button servers = serverAction("服务器", "打开服务器列表");
        servers.setOnClickListener(view -> showServerPicker());
        sshBanner.addView(servers);
        sshBanner.setVisibility(View.GONE);
        workspaceScreen.addView(sshBanner);
    }

    private void updateSshBanner() {
        if (web == null || !isWorkspaceVisible() || !web.getSettings().getBlockNetworkLoads()) {
            sshBanner.setVisibility(View.GONE);
            return;
        }
        SshRequest request = sshRequest;
        boolean connecting = request != null && request.intent != SshIntent.TEST && request.profile.url.equals(serverUrl);
        ServerHealth.Result state = serverHealth.get(serverUrl);
        sshBannerStatus.setText(connecting ? request.status : state == null ? "SSH 连接已断开" : state.label);
        sshRetryButton.setVisibility(connecting ? View.GONE : View.VISIBLE);
        sshBanner.setVisibility(View.VISIBLE);
    }

    private void renderServerList(boolean refresh) {
        serverList.removeAllViews();
        healthLabels.clear();
        checkTimes.clear();
        resourceLabels.clear();
        detailLabels.clear();
        testButtons.clear();
        for (ServerProfiles.Profile profile : serverProfiles.list()) {
            boolean active = profile.url.equals(serverUrl);
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            int cardColor = Color.parseColor(dark ? "#202331" : "#FFFFFF");
            GradientDrawable surface = serverGlass(20, active);
            card.setBackground(surface);
            card.setClipToOutline(true);
            LinearLayout.LayoutParams cardLayout = new LinearLayout.LayoutParams(-1, -2);
            cardLayout.bottomMargin = dp(14);
            serverList.addView(card, active ? 0 : -1, cardLayout);

            LinearLayout row = new LinearLayout(this);
            row.setGravity(Gravity.CENTER_VERTICAL);
            card.addView(row, new LinearLayout.LayoutParams(-1, -2));

            LinearLayout entry = new LinearLayout(this);
            entry.setOrientation(LinearLayout.VERTICAL);
            entry.setPadding(dp(16), dp(16), dp(4), dp(4));
            String address = profile.ssh == null ? profile.url : profile.ssh.displayAddress();
            String transport = profile.ssh != null ? "SSH"
                    : "https".equals(Uri.parse(profile.url).getScheme()) ? "HTTPS" : "HTTP";
            entry.setContentDescription(profile.label() + "，" + transport + "，" + address
                    + (active ? "，上次选择" : ""));
            entry.setFocusable(true);
            entry.setBackground(touchSurface(Color.TRANSPARENT, 12));
            Motion.pressFeedback(entry, Motion.ButtonRole.DISCLOSURE);
            entry.setOnClickListener(v -> openServer(profile));
            row.addView(entry, new LinearLayout.LayoutParams(0, -2, 1));

            TextView name = new TextView(this);
            name.setText(profile.label());
            name.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
            name.setTextColor(foreground);
            name.setTextSize(18);
            name.setMaxLines(2);
            name.setEllipsize(TextUtils.TruncateAt.END);
            LinearLayout identity = new LinearLayout(this);
            identity.setGravity(Gravity.CENTER_VERTICAL);
            entry.addView(identity);
            identity.addView(name, new LinearLayout.LayoutParams(-2, -2, 1));
            if (active) {
                TextView badge = new TextView(this);
                badge.setText("上次使用");
                badge.setTextSize(11);
                badge.setTextColor(accent);
                badge.setPadding(dp(7), dp(3), dp(7), dp(3));
                badge.setBackground(rounded(Color.parseColor(dark ? "#353054" : "#EFEDFF"), 7));
                identity.addView(badge);
            }
            TextView url = new TextView(this);
            url.setText(profile.ssh == null ? transport + "  ·  " + address.substring(address.indexOf("://") + 3) : "SSH  ·  " + address);
            url.setTextColor(muted);
            url.setTextSize(12);
            url.setSingleLine(true);
            url.setEllipsize(TextUtils.TruncateAt.MIDDLE);
            url.setPadding(0, dp(4), 0, 0);
            entry.addView(url);

            TextView actions = new TextView(this);
            actions.setText("⋯");
            actions.setTextColor(muted);
            actions.setTextSize(24);
            actions.setGravity(Gravity.CENTER);
            actions.setContentDescription("管理 " + profile.label());
            actions.setFocusable(true);
            actions.setBackground(touchSurface(Color.TRANSPARENT, 12));
            Motion.pressFeedback(actions, Motion.ButtonRole.ICON);
            actions.setOnClickListener(v -> {
                PopupMenu menu = new PopupMenu(this, actions);
                menu.getMenu().add("编辑").setOnMenuItemClickListener(item -> { showServerEditor(profile); return true; });
                menu.getMenu().add("移除").setOnMenuItemClickListener(item -> { confirmRemoveServer(profile); return true; });
                menu.show();
            });
            row.addView(actions, new LinearLayout.LayoutParams(dp(48), dp(48)));

            LinearLayout statusLine = new LinearLayout(this);
            statusLine.setOrientation(compactMetrics() ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
            statusLine.setGravity(Gravity.CENTER_VERTICAL);
            statusLine.setPadding(dp(16), 0, dp(8), 0);
            card.addView(statusLine);
            TextView health = new TextView(this);
            health.setTextSize(14);
            health.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
            health.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            statusLine.addView(health, compactMetrics() ? new LinearLayout.LayoutParams(-1, -2)
                    : new LinearLayout.LayoutParams(0, -2, 1));
            healthLabels.put(profile.url, health);
            Button test = serverAction("测试连接", "测试连接 · " + profile.label());
            test.setOnClickListener(v -> checkServer(profile, true));
            testButtons.put(profile.url, test);
            statusLine.addView(test);
            LinearLayout resources = new LinearLayout(this);
            resources.setOrientation(LinearLayout.VERTICAL);
            resources.setPadding(dp(16), 0, dp(16), 0);
            card.addView(resources);
            resourceLabels.put(profile.url, resources);

            if (!profile.recentSessionTitle.isEmpty()) {
                TextView recent = new TextView(this);
                recent.setText("上次会话 · " + profile.recentSessionTitle);
                recent.setTextColor(muted);
                recent.setTextSize(12);
                recent.setMaxLines(2);
                recent.setEllipsize(TextUtils.TruncateAt.END);
                recent.setPadding(dp(16), dp(10), dp(16), 0);
                card.addView(recent);
            }

            LinearLayout buttons = new LinearLayout(this);
            buttons.setPadding(dp(16), dp(16), dp(16), dp(16));
            card.addView(buttons);
            LinearLayout details = new LinearLayout(this);
            details.setOrientation(LinearLayout.VERTICAL);
            details.setPadding(dp(14), dp(8), dp(14), dp(8));
            details.setBackground(serverGlass(16, true));
            details.setVisibility(View.GONE);
            LinearLayout.LayoutParams detailLayout = new LinearLayout.LayoutParams(-1, -2);
            detailLayout.setMargins(dp(16), 0, dp(16), dp(16));
            card.addView(details, detailLayout);
            LinearLayout stats = new LinearLayout(this);
            stats.setOrientation(LinearLayout.VERTICAL);
            details.addView(stats);
            detailLabels.put(profile.url, stats);
            TextView timestamp = detailRow(details, "连接检测");
            checkTimes.put(profile.url, timestamp);
            Button toggle = serverAction("更多信息", "更多信息 · " + profile.label());
            toggle.setOnClickListener(v -> {
                boolean expand = details.getVisibility() != View.VISIBLE;
                Motion.animateDisclosure(card);
                details.setVisibility(expand ? View.VISIBLE : View.GONE);
                String label = expand ? "收起信息" : "更多信息";
                toggle.setText(label);
                toggle.setContentDescription(label + " · " + profile.label());
                if (expand) details.post(() -> details.requestRectangleOnScreen(
                        new android.graphics.Rect(0, 0, details.getWidth(), details.getHeight())));
            });
            boolean retry = active && unavailablePage != null;
            String action = retry ? "重试连接" : "打开工作台";
            Button connect = serverAction(action, action + " · " + profile.label());
            connect.setOnClickListener(v -> openServer(profile, retry));
            boolean primary = active || serverProfiles.get(serverUrl) == null;
            connect.setTextColor(primary ? cardColor : accent);
            connect.setBackground(touchSurface(primary ? accent : panelColor(), 12));
            toggle.setBackground(new RippleDrawable(
                    ColorStateList.valueOf(dark ? 0x28ffffff : 0x241b1646), serverGlass(14, true), null));
            boolean stack = compactMetrics();
            if (stack) buttons.setOrientation(LinearLayout.VERTICAL);
            for (Button button : new Button[]{connect, toggle}) {
                button.setTextSize(14);
                button.setMinHeight(dp(48));
                button.setPadding(dp(4), dp(8), dp(4), dp(8));
                LinearLayout.LayoutParams layout = stack ? new LinearLayout.LayoutParams(-1, -2)
                        : new LinearLayout.LayoutParams(0, -2, button == connect ? 1.45f : 1);
                if (button == toggle) layout.setMargins(stack ? 0 : dp(10), stack ? dp(8) : 0, 0, 0);
                buttons.addView(button, layout);
            }
            updateHealthLabel(profile.url);
            if (profile.ssh == null || !profile.ssh.fingerprint.isEmpty()) {
                if (refresh) checkServer(profile, false);
            }
            else if (!serverHealth.containsKey(profile.url) && !isSshRequestFor(profile.url)) {
                health.setText("首次连接请先测试并确认 SSH 指纹");
            }
        }
        if (serverList.getChildCount() == 0) {
            TextView hint = new TextView(this);
            hint.setText("添加 SSH 服务器或 CloudCLI 网页地址。");
            hint.setTextColor(muted);
            serverList.addView(hint);
        }
    }

    private Button serverAction(String label, String description) {
        Button action = new Button(this, null, android.R.attr.borderlessButtonStyle);
        action.setText(label);
        action.setContentDescription(description);
        action.setTextSize(13);
        action.setTextColor(accent);
        action.setAllCaps(false);
        Motion.pressFeedback(action);
        return action;
    }

    private void showConnectionLabel(String text) {
        connectionLabel.setText(text);
        connectionLabel.setVisibility(text.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private boolean compactMetrics() {
        Configuration config = getResources().getConfiguration();
        return config.screenWidthDp < 350 || config.fontScale > 1.15f;
    }

    private int panelColor() {
        return Color.parseColor(dark ? "#292D40" : "#F4F5FA");
    }

    private int warningColor() {
        return Color.parseColor(dark ? "#FFB467" : "#B45C09");
    }

    private TextView detailRow(LinearLayout parent, String title) {
        LinearLayout line = new LinearLayout(this);
        line.setPadding(0, dp(8), 0, dp(8));
        parent.addView(line);
        TextView key = new TextView(this);
        key.setText(title);
        key.setTextSize(13);
        key.setTextColor(muted);
        line.addView(key);
        TextView value = new TextView(this);
        value.setTextSize(13);
        value.setTextColor(foreground);
        value.setGravity(Gravity.END);
        value.setPadding(dp(8), 0, 0, 0);
        line.addView(value, new LinearLayout.LayoutParams(0, -2, 1));
        return value;
    }

    private void renderMetrics(LinearLayout container, LinearLayout info, HostSnapshot.Sample sample) {
        if (container.getTag() == sample && info.getChildCount() > 0) return;
        container.setTag(sample);
        container.removeAllViews();
        info.removeAllViews();
        if (sample == null || sample == PENDING_METRICS || sample.notice != null) {
            detailRow(info, "性能").setText(sample == null ? "连接后可查看" :
                    sample == PENDING_METRICS ? "正在采集…" : sample.notice);
            if (sample == null) return;
        } else {
            detailRow(info, "主机名").setText(sample.host);
            detailRow(info, "显卡").setText(sample.graphics);
            detailRow(info, "内存").setText(sample.memory);
            detailRow(info, "根分区").setText(sample.disk);
        }
        if (sample.notice != null) {
            TextView note = new TextView(this);
            note.setText(sample.notice);
            note.setTextSize(13);
            note.setTextColor(muted);
            container.addView(note);
            return;
        }
        String[] labels = {"CPU", "GPU", "内存", "磁盘"};
        int[] colors = {accent, Color.parseColor(dark ? "#62CBDC" : "#07849A"),
                Color.parseColor(dark ? "#80ABFF" : "#3874DC"), Color.parseColor(dark ? "#5BE1BB" : "#148467")};
        int columns = compactMetrics() ? 2 : 4;
        for (int i = 0; i < sample.values.length; i += columns) {
            LinearLayout row = new LinearLayout(this);
            if (i > 0) row.setPadding(0, dp(8), 0, 0);
            container.addView(row);
            for (int col = 0; col < columns; col++) {
                LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, -2, 1);
                if (col > 0) params.leftMargin = dp(14);
                row.addView(metricTile(labels[i + col], sample.values[i + col], colors[i + col]), params);
            }
        }
    }

    private GradientDrawable serverGlass(int radius, boolean highlighted) {
        int[] colors = dark
                ? new int[] {0xff32364b, 0xf2202330, highlighted ? 0xff292841 : 0xff202331}
                : new int[] {0xffffffff, 0xf7f7f8ff, highlighted ? 0xffeae7fc : 0xfff6f7fc};
        GradientDrawable glass = new GradientDrawable(GradientDrawable.Orientation.TL_BR, colors);
        glass.setCornerRadius(dp(radius));
        glass.setStroke(dp(1), dark ? 0xff45485f : 0xffe3e4f0);
        return glass;
    }

    private View metricTile(String label, int value, int color) {
        LinearLayout tile = new LinearLayout(this);
        tile.setOrientation(LinearLayout.VERTICAL);
        tile.setPadding(0, dp(4), 0, dp(4));
        TextView name = new TextView(this);
        name.setText(label);
        name.setTextColor(muted);
        name.setTextSize(12);
        tile.addView(name);
        TextView amount = new TextView(this);
        amount.setText(value < 0 ? "—" : value + "%");
        amount.setTextSize(20);
        amount.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        amount.setTextColor(value >= 90 ? warningColor() : foreground);
        tile.addView(amount);
        LinearLayout track = new LinearLayout(this);
        track.setBackground(rounded(Color.parseColor(dark ? "#41465D" : "#DFE2ED"), 3));
        track.setWeightSum(100);
        LinearLayout.LayoutParams trackLayout = new LinearLayout.LayoutParams(-1, dp(5));
        trackLayout.topMargin = dp(8);
        tile.addView(track, trackLayout);
        if (value > 0) {
            View fill = new View(this);
            fill.setBackground(rounded(value >= 90 ? warningColor() : color, 3));
            track.addView(fill, new LinearLayout.LayoutParams(0, -1, value));
            Motion.growMetric(fill);
        }
        return tile;
    }

    private void updateHealthLabel(String url) {
        TextView view = healthLabels.get(url);
        Button test = testButtons.get(url);
        ServerHealth.Result status = serverHealth.get(url);
        boolean checking = checkingServers.containsKey(url);
        SshRequest request = sshRequest;
        boolean connecting = request != null && request.profile.url.equals(url);
        boolean ready = !connecting && !checking && status != null;
        if (view != null) {
            TextView timestamp = checkTimes.get(url);
            ((View) timestamp.getParent()).setVisibility(ready ? View.VISIBLE : View.GONE);
            if (ready) timestamp.setText((status.online && !status.version.isEmpty()
                    ? status.version + "  ·  " : "") + status.checkedTime);
            if (ready && status.online) {
                view.setText("●  在线   " + status.latencyMs + " ms");
                view.setTextColor(status.latencyMs >= 150 ? warningColor() : Color.parseColor(dark ? "#5BE1BB" : "#00795E"));
            } else {
                view.setText(connecting ? request.status : checking ? "正在检测…" : status == null ? "尚未测试" : status.label);
                view.setTextColor(ready ? warningColor() : muted);
            }
        }
        LinearLayout resources = resourceLabels.get(url);
        if (resources != null) {
            HostSnapshot.Sample sample = checking || connecting ? PENDING_METRICS : resourceStatus.get(url);
            renderMetrics(resources, detailLabels.get(url), sample);
            resources.setVisibility(sample == null ? View.GONE : View.VISIBLE);
            resources.setAlpha(sample == PENDING_METRICS ? 0.6f : 1f);
        }
        if (test != null) {
            boolean busy = connecting || checking || resourceStatus.get(url) == PENDING_METRICS;
            boolean finished = test.getVisibility() == View.VISIBLE && !test.isEnabled() && !busy;
            test.setEnabled(!busy);
            if (finished && view != null) Motion.revealResult(view);
            test.setText(busy ? "检测中…" : "测试连接");
            test.setAlpha(busy ? 0.65f : 1f);
        }
    }

    private void clearSample(String url) {
        checkingServers.remove(url);
        resourceStatus.remove(url);
        HostSnapshot snapshot = snapshots.remove(url);
        if (snapshot != null) snapshot.close();
    }

    private void sampleHost(String url, SshTunnel temporary) {
        clearSample(url);
        resourceStatus.put(url, PENDING_METRICS);
        updateHealthLabel(url);
        snapshots.put(url, new HostSnapshot(this, url, temporary, result -> {
            snapshots.remove(url);
            resourceStatus.put(url, result);
            updateHealthLabel(url);
        }));
    }

    private void checkServer(ServerProfiles.Profile profile, boolean force) {
        String url = profile.url;
        ServerHealth.Result previous = serverHealth.get(url);
        if (isSshRequestFor(url) || checkingServers.containsKey(url)) return;
        if (!force && previous != null && previous.isFresh()
                && (!previous.online || resourceStatus.containsKey(url))) return;
        clearSample(url);
        if (force && profile.ssh != null) {
            startSshRequest(profile, SshIntent.TEST, false);
            return;
        }
        Object ticket = new Object();
        checkingServers.put(url, ticket);
        updateHealthLabel(url);
        healthWorkers.execute(() -> {
            SshTunnel tunnel = null;
            ServerHealth.Result state;
            try {
                if (profile.ssh == null) {
                    state = ServerHealth.check(url);
                } else {
                    // A separate temporary forward cannot displace a workspace or start a stopped service.
                    SshRequest probe = new SshRequest(profile, SshIntent.TEST, false);
                    tunnel = connectTunnel(profile, probe);
                    state = ServerHealth.checkTunnel(tunnel.url);
                    if (state.unreachable) state = new ServerHealth.Result(false, "SSH 已连通 · CloudCLI 暂不可达");
                }
            } catch (SshTunnel.Failure failure) {
                state = new ServerHealth.Result(false, failure.getMessage());
            }
            SshTunnel temporary = tunnel;
            ServerHealth.Result result = state;
            runOnUiThread(() -> {
                if (isDestroyed() || isFinishing() || !checkingServers.remove(url, ticket)) {
                    if (temporary != null) temporary.close();
                    return;
                }
                serverHealth.put(url, result);
                if (result.online) sampleHost(url, temporary);
                else {
                    if (temporary != null) temporary.close();
                    updateHealthLabel(url);
                }
            });
        });
    }

    private AlertDialog.Builder serverDialog() {
        return new AlertDialog.Builder(this, dark
            ? R.style.CloudCliDialogDark
            : R.style.CloudCliDialogLight);
    }

    private void showServerEditor(ServerProfiles.Profile previous) {
        if (previous == null) {
            serverDialog().setTitle("添加服务器").setItems(new String[] {"网址（HTTP / HTTPS）", "SSH 连接"},
                    (dialog, option) -> { if (option == 0) showAddressEditor(null); else showSshEditor(null); }).show();
        } else if (previous.ssh == null) showAddressEditor(previous);
        else showSshEditor(previous);
    }

    private void showSshEditor(ServerProfiles.Profile previous) {
        sshEditor = new SshServerEditor(this, serverDialog(), healthWorkers, previous, () -> {
            try { startActivityForResult(SshServerEditor.keyPicker(), SSH_KEY_PICKER); }
            catch (ActivityNotFoundException unavailable) { toast("这台设备没有可用的文件选择器"); }
        }, profile -> {
            boolean changed = previous != null && !previous.url.equals(profile.url);
            boolean wasActive = previous != null && previous.url.equals(serverUrl);
            if (previous != null && isSshRequestFor(previous.url)) cancelPendingConnection();
            if (previous != null) clearSample(previous.url);
            serverProfiles.save(profile, previous, false);
            serverHealth.remove(profile.url);
            if (changed) {
                serverHealth.remove(previous.url);
                SshCredentials.remove(getPreferences(MODE_PRIVATE), previous.url);
            }
            if (wasActive && changed) clearCurrentWorkspace();
            showServerPicker();
            if (previous == null || wasActive && changed) openServer(profile);
        });
        sshEditor.show();
    }

    private void showAddressEditor(ServerProfiles.Profile previous) {
        AlertDialog.Builder dialog = serverDialog();
        LinearLayout form = new LinearLayout(dialog.getContext());
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(dp(20), dp(6), dp(20), 0);
        EditText name = new EditText(form.getContext());
        name.setSingleLine(true);
        name.setHint("名称（可选）");
        name.setFilters(new InputFilter[] { new InputFilter.LengthFilter(80) });
        form.addView(name);
        EditText address = new EditText(form.getContext());
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setSingleLine(true);
        address.setHint("https://你的服务器/cloudcli/");
        form.addView(address);
        if (previous != null) {
            name.setText(previous.name);
            address.setText(previous.url);
        }
        AlertDialog editor = dialog
            .setTitle(previous == null ? "添加服务器" : "编辑服务器")
            .setView(form)
            .setNegativeButton("取消", null)
            .setPositiveButton(previous == null ? "保存并连接" : "保存", null)
            .create();
        editor.setOnShowListener(d -> editor.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String url = ServerProfiles.normalizeUrl(address.getText().toString());
            if (url == null) {
                address.setError("请输入完整的 HTTP 或 HTTPS 服务地址");
                return;
            }
            if (serverProfiles.get(url) != null && (previous == null || !previous.url.equals(url))) {
                address.setError("该地址已保存在服务器列表中");
                return;
            }
            ServerProfiles.Profile profile = new ServerProfiles.Profile(url, name.getText().toString().trim());
            boolean connect = previous == null || previous.url.equals(serverUrl) && !url.equals(serverUrl);
            if (previous != null) {
                clearSample(previous.url);
                serverHealth.remove(previous.url);
            }
            serverProfiles.save(profile, previous, connect);
            editor.dismiss();
            if (connect) openServer(profile);
            else showServerPicker();
        }));
        editor.show();
    }

    private void confirmRemoveServer(ServerProfiles.Profile profile) {
        serverDialog()
            .setTitle("移除此服务器？")
            .setMessage(profile.label())
            .setNegativeButton("取消", null)
            .setPositiveButton("移除", (dialog, which) -> {
                if (isSshRequestFor(profile.url)) cancelPendingConnection();
                clearSample(profile.url);
                serverProfiles.remove(profile);
                serverHealth.remove(profile.url);
                if (profile.ssh != null) SshCredentials.remove(getPreferences(MODE_PRIVATE), profile.url);
                if (profile.url.equals(serverUrl)) clearCurrentWorkspace();
                showServerPicker();
            }).show();
    }

    private void openServer(ServerProfiles.Profile profile) {
        openServer(profile, false);
    }

    private void openServer(ServerProfiles.Profile profile, boolean reload) {
        ServerProfiles.Profile saved = serverProfiles.get(profile.url);
        if (saved == null) return;
        if (saved.ssh != null && !hasSshTunnel(saved.url)) {
            if (isSshRequestFor(saved.url) && sshRequest.intent != SshIntent.TEST) {
                sshRequest.showWorkspace = true;
                sshRequest.reload |= reload;
                return;
            }
            startSshRequest(saved, SshIntent.OPEN, reload);
            return;
        }
        cancelPendingConnection();
        finishOpenServer(saved, reload, null, true);
    }

    private void finishOpenServer(ServerProfiles.Profile profile, boolean reload, SshTunnel connected, boolean revealWorkspace) {
        boolean changed = !profile.url.equals(serverUrl);
        if (changed) {
            unavailablePage = null;
            NotificationService.disable(this);
            sshInterruptedPage = null;
            serverUrl = profile.url;
            replaceWorkspaceView();
            dropSshTunnel();
        }
        if (connected != null) {
            sshTunnel = connected;
            serverBrowserButton.setVisibility(View.VISIBLE);
            SshTunnel.setNotificationTransport(connected);
            web.getSettings().setBlockNetworkLoads(false);
            mainHandler.removeCallbacks(sshMonitor);
            mainHandler.postDelayed(sshMonitor, SSH_MONITOR_INTERVAL);
        }
        if (!profile.url.equals(serverProfiles.selectedUrl())) serverProfiles.select(profile);
        String notification = pendingNotificationUrl;
        pendingNotificationUrl = null;
        String interrupted = sshInterruptedPage != null ? sshInterruptedPage : unavailablePage;
        sshInterruptedPage = null;
        unavailablePage = null;
        String target = notification != null ? notification : interrupted;
        if (target != null && withinWorkspace(Uri.parse(serverUrl), Uri.parse(target))) {
            loadWorkspace(target, revealWorkspace);
            return;
        }
        if (reload || changed || web.getUrl() == null || openingWorkspace) {
            loadWorkspace(serverUrl, revealWorkspace);
            return;
        }
        if (connected != null && trustedWorkspacePage(web.getUrl())) {
            // Wake the chat websocket now that its original origin is reachable again.
            web.evaluateJavascript("window.dispatchEvent(new Event('online'))", null);
        }
        if (revealWorkspace) showWorkspace();
        else updateSshBanner();
    }

    private boolean isSshRequestFor(String url) {
        return sshRequest != null && sshRequest.profile.url.equals(url);
    }

    private void startSshRequest(ServerProfiles.Profile profile, SshIntent intent, boolean reload) {
        cancelPendingConnection();
        clearSample(profile.url);
        SshRequest request = new SshRequest(profile, intent, reload);
        sshRequest = request;
        boolean sameWorkspace = profile.url.equals(serverUrl) && web.getUrl() != null;
        if (intent != SshIntent.TEST && profile.url.equals(serverUrl)) suspendSshWorkspace();
        if (intent == SshIntent.OPEN && !sameWorkspace) showServerPicker();
        runSshAttempt(request);
    }

    private void runSshAttempt(SshRequest request) {
        if (!isCurrentSshRequest(request)) return;
        request.attempt++;
        request.retry = null;
        setSshStatus(request, SshTunnel.Stage.CONNECT.label);
        ServerProfiles.Profile profile = request.profile;
        sshWorkers.execute(() -> {
            if (request.cancelled) return;
            SshTunnel candidate = null;
            try {
                candidate = connectTunnel(profile, request);
                if (request.cancelled) return;
                ServerHealth.Result health = candidate.awaitWorkspace(profile.ssh.managed, () -> request.cancelled,
                        step -> runOnUiThread(() -> setSshStatus(request, step.label)));
                if (request.cancelled) return;
                if (!health.online) throw new SshTunnel.Failure("CloudCLI 检查失败 · " + health.label, true);
                SshTunnel ready = candidate;
                candidate = null;
                ServerHealth.Result readyHealth = health;
                runOnUiThread(() -> finishSshAttempt(request, ready, readyHealth));
            } catch (SshTunnel.HostTrustRequired unverified) {
                runOnUiThread(() -> confirmSshHost(request, unverified.fingerprint));
            } catch (SshTunnel.Failure failure) {
                runOnUiThread(() -> failSshAttempt(request, failure));
            } finally {
                if (candidate != null) candidate.close();
            }
        });
    }

    private SshTunnel connectTunnel(ServerProfiles.Profile profile, SshRequest request) throws SshTunnel.Failure {
        SshCredentials credentials;
        try { credentials = SshCredentials.load(getPreferences(MODE_PRIVATE), profile.url); }
        catch (Exception unavailable) {
            throw new SshTunnel.Failure("无法读取保存的 SSH 凭据，请在服务器设置中更新", false);
        }
        try (SshCredentials saved = credentials) {
            return SshTunnel.connect(request.tunnelUrl, profile.ssh, saved,
                    step -> runOnUiThread(() -> setSshStatus(request, step.label)));
        }
    }

    private boolean isCurrentSshRequest(SshRequest request) {
        return sshRequest == request && !request.cancelled && !isFinishing() && !isDestroyed();
    }

    private void setSshStatus(SshRequest request, String label) {
        if (!isCurrentSshRequest(request)) return;
        request.status = request.intent == SshIntent.RECOVER
                ? "SSH 重连 " + request.attempt + "/" + SSH_RETRY_DELAYS.length + " · " + label : label;
        updateHealthLabel(request.profile.url);
        updateSshBanner();
    }

    private void confirmSshHost(SshRequest request, String fingerprint) {
        if (!isCurrentSshRequest(request)) return;
        setSshStatus(request, "等待确认主机指纹…");
        request.trustDialog = serverDialog()
            .setTitle("信任这台 SSH 主机？")
            .setMessage(request.profile.ssh.displayAddress() + "\n\n" + fingerprint
                    + "\n\n请与服务器上显示的指纹核对。确认一致后，CloudCLI 会记住这枚指纹。")
            .setNegativeButton("取消", (dialog, which) -> rejectSshHost(request))
            .setPositiveButton("核对一致并连接", (dialog, which) -> {
                if (!isCurrentSshRequest(request)) return;
                ServerProfiles.Profile trusted = serverProfiles.pinSshHost(request.profile, fingerprint);
                if (trusted == null) {
                    failSshAttempt(request, new SshTunnel.Failure("服务器配置已变更，请重新连接", false));
                    return;
                }
                request.profile = trusted;
                if (!isWorkspaceVisible()) renderServerList(false);
                runSshAttempt(request);
            })
            .setOnCancelListener(dialog -> rejectSshHost(request))
            .create();
        request.trustDialog.setOnDismissListener(dialog -> request.trustDialog = null);
        request.trustDialog.show();
    }

    private void rejectSshHost(SshRequest request) {
        failSshAttempt(request, new SshTunnel.Failure("SSH 主机指纹尚未确认", false));
    }

    private void finishSshAttempt(SshRequest request, SshTunnel tunnel, ServerHealth.Result health) {
        if (!isCurrentSshRequest(request)) {
            tunnel.close();
            return;
        }
        if (!tunnel.isConnected()) {
            tunnel.close();
            failSshAttempt(request, new SshTunnel.Failure("SSH 连接已断开", true));
            return;
        }
        serverHealth.put(request.profile.url, health);
        cancelPendingConnection();
        if (request.intent == SshIntent.TEST) sampleHost(request.profile.url, tunnel);
        else finishOpenServer(request.profile, request.reload, tunnel, request.showWorkspace);
    }

    private void failSshAttempt(SshRequest request, SshTunnel.Failure failure) {
        if (!isCurrentSshRequest(request)) return;
        if (request.intent == SshIntent.RECOVER && failure.retryable && request.attempt < SSH_RETRY_DELAYS.length) {
            long delay = SSH_RETRY_DELAYS[request.attempt];
            setSshStatus(request, failure.getMessage() + " · " + delay / 1000 + " 秒后重试");
            request.retry = () -> runSshAttempt(request);
            mainHandler.postDelayed(request.retry, delay);
            return;
        }
        serverHealth.put(request.profile.url, new ServerHealth.Result(false, failure.getMessage()));
        cancelPendingConnection();
    }

    private void suspendSshWorkspace() {
        closeServerBrowser();
        web.getSettings().setBlockNetworkLoads(true);
        mainHandler.removeCallbacks(sshMonitor);
        if (sshTunnel != null) sshTunnel.close();
        sshTunnel = null;
    }

    private void recoverSshWorkspace(ServerProfiles.Profile profile) {
        if (sshRequest == null) startSshRequest(profile, SshIntent.RECOVER, false);
    }

    private void watchSshTunnel() {
        if (sshTunnel == null || isDestroyed() || isFinishing()) return;
        if (!sshTunnel.isConnected()) {
            ServerProfiles.Profile current = serverProfiles.get(serverUrl);
            if (current != null && current.ssh != null && sshRequest == null) {
                recoverSshWorkspace(current);
                return;
            }
            web.getSettings().setBlockNetworkLoads(true);
            updateSshBanner();
        }
        mainHandler.postDelayed(sshMonitor, SSH_MONITOR_INTERVAL);
    }

    private boolean hasSshTunnel(String url) {
        return sshTunnel != null && sshTunnel.url.equals(url) && sshTunnel.isConnected();
    }

    private void cancelPendingConnection() {
        SshRequest pending = sshRequest;
        if (pending == null) return;
        sshRequest = null;
        pending.cancelled = true;
        if (pending.retry != null) mainHandler.removeCallbacks(pending.retry);
        if (pending.trustDialog != null) pending.trustDialog.dismiss();
        updateHealthLabel(pending.profile.url);
        updateSshBanner();
    }

    private void dropSshTunnel() {
        closeServerBrowser();
        mainHandler.removeCallbacks(sshMonitor);
        if (sshTunnel != null || SshTunnel.holdsNotificationProfile(serverUrl)) NotificationService.disable(this);
        SshTunnel.setNotificationTransport(null);
        if (sshTunnel != null) sshTunnel.close();
        sshTunnel = null;
    }

    private void clearCurrentWorkspace() {
        NotificationService.disable(this);
        serverUrl = "";
        unavailablePage = null;
        sshInterruptedPage = null;
        pendingNotificationUrl = null;
        replaceWorkspaceView();
        dropSshTunnel();
    }

    private void returnToWorkspace(boolean refresh) {
        ServerProfiles.Profile current = serverProfiles.get(serverUrl);
        if (current == null) return;
        if (unavailablePage != null) openServer(current, true);
        else if (!refresh || current.ssh != null && !hasSshTunnel(current.url)) openServer(current);
        else {
            cancelPendingConnection();
            loadWorkspace(web.getUrl() == null ? current.url : web.getUrl(), true);
        }
    }

    private void replaceWorkspaceView() {
        // A new WebView keeps Back and pending callbacks scoped to the selected host.
        discardWorkspaceView();
        createWorkspaceView();
    }

    private void discardWorkspaceView() {
        discardWorkspaceView(true);
    }

    private void discardWorkspaceView(boolean rendererRunning) {
        WebView previous = web;
        web = null;
        lastWorkspaceLocation = null;
        openingWorkspace = false;
        if (files != null) files.onReceiveValue(null);
        files = null;
        speechRequestId = null;
        speechPageUrl = null;
        notificationPermissionPage = null;
        if (previous == null) return;
        if (rendererRunning) previous.stopLoading();
        workspaceScreen.removeView(previous);
        previous.destroy();
    }
    private void toast(String message) { Toast.makeText(this, message, Toast.LENGTH_LONG).show(); }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == SAVE_WORKSPACE_FILE) {
            WorkspaceDownload download = pendingDownload;
            pendingDownload = null;
            if (download != null && result == RESULT_OK && data != null && data.getData() != null) {
                Uri destination = data.getData();
                downloadWorker.execute(() -> {
                    mainHandler.post(() -> startWorkspaceDownloadProgress(download));
                    try {
                        String mimeType = download.save(getContentResolver(), destination);
                        mainHandler.post(() -> {
                            clearWorkspaceDownloadProgress();
                            showSavedWorkspaceFile(destination, download.filename, mimeType);
                        });
                    } catch (Exception failed) {
                        mainHandler.post(() -> {
                            clearWorkspaceDownloadProgress();
                            if (!isFinishing() && !isDestroyed()) toast("文件保存失败，请重试");
                        });
                    }
                });
            }
            return;
        }
        if (request == SSH_KEY_PICKER) {
            if (result == RESULT_OK && data != null && data.getData() != null && sshEditor != null) sshEditor.acceptKey(data.getData());
            return;
        }
        if (request == SPEECH_INPUT && speechRequestId != null) {
            String id = speechRequestId;
            String page = speechPageUrl;
            speechRequestId = null;
            speechPageUrl = null;
            if (page != null && page.equals(web.getUrl()) && sameOrigin(Uri.parse(serverUrl), Uri.parse(page))) {
                ArrayList<String> words = data == null ? null : data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                String text = result == RESULT_OK && words != null && !words.isEmpty() ? words.get(0) : "";
                // JSONObject quoting keeps dictated text out of executable JavaScript.
                web.evaluateJavascript("window.dispatchEvent(new CustomEvent('cloudcli:dictation',{detail:{id:"
                    + JSONObject.quote(id) + ",text:" + JSONObject.quote(text) + "}}))", null);
            }
            return;
        }
        if (request == FILE_PICKER && files != null) {
            ValueCallback<Uri[]> pendingFiles = files;
            files = null;
            // Photo/document providers may return multiple selections only through ClipData.
            if (result == RESULT_OK && data != null && data.getClipData() != null) {
                android.content.ClipData selected = data.getClipData();
                Uri[] uris = new Uri[selected.getItemCount()];
                for (int i = 0; i < uris.length; i++) uris[i] = selected.getItemAt(i).getUri();
                pendingFiles.onReceiveValue(uris);
            } else {
                pendingFiles.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            }
        }
    }
    @Override public void onBackPressed() {
        if (!isWorkspaceVisible()) {
            super.onBackPressed();
        } else if (web.canGoBack()) web.goBack();
        else showServerPicker();
    }
    @Override protected void onStart() {
        super.onStart();
        if (!openingWorkspace && !isWorkspaceVisible()) {
            for (ServerProfiles.Profile profile : serverProfiles.list()) {
                if (profile.ssh == null || !profile.ssh.fingerprint.isEmpty()) checkServer(profile, false);
            }
        }
    }

    @Override protected void onResume() {
        super.onResume();
        mainHandler.removeCallbacks(sshMonitor);
        watchSshTunnel();
    }
    @Override protected void onDestroy() {
        if (pdfCitationDialog != null) pdfCitationDialog.dismiss();
        cancelPendingConnection();
        if (sshEditor != null) sshEditor.dismiss();
        discardWorkspaceView();
        dropSshTunnel();
        sshWorkers.shutdownNow();
        checkingServers.clear();
        for (String url : new ArrayList<>(snapshots.keySet())) clearSample(url);
        healthWorkers.shutdownNow();
        downloadWorker.shutdown();
        clearWorkspaceDownloadProgress();
        super.onDestroy();
    }
}
