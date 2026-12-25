package ai.cloudcli.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.IBinder;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** Explicitly enabled receiver: long polls the selected authenticated server even when WebView is paused. */
public final class NotificationService extends Service {
    static final String STOP = "ai.cloudcli.mobile.STOP_NOTIFICATIONS";
    private static final String CONNECTION = "cloudcli-connection";
    private static final String TASKS = "cloudcli-tasks";
    private static final int STATUS_ID = 41;
    private volatile boolean running;
    private volatile HttpURLConnection connection;
    private Thread worker;
    private LiveTaskNotification liveTask;

    static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("cloudcli-notifications", MODE_PRIVATE);
    }

    static void disable(Context context) {
        preferences(context).edit().putBoolean("enabled", false).remove("token").remove("cookie").remove("cursor").apply();
        context.stopService(new Intent(context, NotificationService.class));
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        liveTask = new LiveTaskNotification(this);
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CONNECTION, "后台提醒连接", NotificationManager.IMPORTANCE_LOW));
        manager.createNotificationChannel(new NotificationChannel(TASKS, "任务完成与待确认", NotificationManager.IMPORTANCE_HIGH));
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if ((intent != null && STOP.equals(intent.getAction())) || !preferences(this).getBoolean("enabled", false)) {
            disable(this); stopSelf(); return START_NOT_STICKY;
        }
        startForeground(STATUS_ID, status("正在连接任务提醒…"));
        if (worker == null || !worker.isAlive()) {
            running = true;
            worker = new Thread(this::receive, "cloudcli-notifications");
            worker.start();
        } else if (connection != null) connection.disconnect();
        return START_NOT_STICKY;
    }

    private Notification status(String text) {
        Intent stop = new Intent(this, NotificationService.class).setAction(STOP);
        PendingIntent cancel = PendingIntent.getService(this, 42, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CONNECTION).setSmallIcon(ai.cloudcli.mobile.R.drawable.notification_icon)
            .setContentTitle("CloudCLI 后台提醒").setContentText(text).setOngoing(true).setOnlyAlertOnce(true)
            .setContentIntent(open).addAction(new Notification.Action.Builder(null, "关闭提醒", cancel).build()).build();
    }

    private void updateStatus(String text) {
        if (running) getSystemService(NotificationManager.class).notify(STATUS_ID, status(text));
    }

    private void receive() {
        int failures = 0;
        while (running && preferences(this).getBoolean("enabled", false)) {
            HttpURLConnection request = null;
            try {
                SharedPreferences prefs = preferences(this);
                if (!getSystemService(NotificationManager.class).areNotificationsEnabled()) {
                    prefs.edit().putBoolean("enabled", false).remove("token").remove("cookie").apply();
                    break;
                }
                String base = prefs.getString("server", "");
                boolean ssh = prefs.getBoolean("sshTransport", false);
                if (ssh && !SshTunnel.canSendNotifications(base)) {
                    if (SshTunnel.holdsNotificationProfile(base)) throw new IllegalStateException("SSH reconnecting");
                    prefs.edit().putBoolean("enabled", false).remove("token").remove("cookie").apply();
                    break;
                }
                String device = prefs.getString("deviceId", "");
                String query = "api/notifications/events?deviceId=" + Uri.encode(device);
                if (liveTask.supported()) query += "&live=1";
                if (prefs.contains("cursor")) query += "&after=" + prefs.getLong("cursor", 0);
                URL url = new URL(new URL(base.endsWith("/") ? base : base + "/"), query);
                if (!"https".equals(url.getProtocol()) && !"http".equals(url.getProtocol())) throw new IllegalStateException("Invalid server");
                request = (HttpURLConnection) (ssh ? url.openConnection(Proxy.NO_PROXY) : url.openConnection());
                connection = request;
                request.setInstanceFollowRedirects(false);
                request.setConnectTimeout(10_000);
                request.setReadTimeout(35_000);
                request.setRequestProperty("Accept", "application/json");
                String token = prefs.getString("token", "");
                String cookie = prefs.getString("cookie", "");
                if (!token.isEmpty()) request.setRequestProperty("Authorization", "Bearer " + token);
                if (!cookie.isEmpty()) request.setRequestProperty("Cookie", cookie);
                int code = request.getResponseCode();
                if (code == 401 || code == 403) {
                    prefs.edit().putBoolean("enabled", false).remove("token").remove("cookie").apply();
                    break;
                }
                if (code != 200) throw new IllegalStateException("Notification connection unavailable");
                String refreshed = request.getHeaderField("X-Refreshed-Token");
                if (refreshed != null && refreshed.matches("[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+")
                    && running && token.equals(prefs.getString("token", ""))) prefs.edit().putString("token", refreshed).apply();
                JSONObject result = new JSONObject(read(request.getInputStream()));
                JSONArray events = result.optJSONArray("events");
                if (events == null) throw new IllegalStateException("Invalid notification response");
                JSONObject snapshot = result.optJSONObject("live");
                long snapshotTime = snapshot == null ? Long.MAX_VALUE : snapshot.optLong("serverTime", Long.MAX_VALUE);
                JSONObject liveOutcome = null;
                for (int index = 0; index < events.length() && running; index++) {
                    JSONObject event = events.getJSONObject(index);
                    JSONObject payload = event.getJSONObject("payload");
                    if (!showTask(payload, base)) break;
                    JSONObject data = payload.optJSONObject("data");
                    if (data != null && event.optLong("at") > snapshotTime - 45_000) {
                        String eventCode = data.optString("code");
                        if ("run.stopped".equals(eventCode) || "run.failed".equals(eventCode)
                            || "run.background_completed".equals(eventCode)) {
                            if (liveTask.isTracking(data.optString("sessionId"))) {
                                liveOutcome = new JSONObject().put("sessionId", data.optString("sessionId"))
                                    .put("sessionName", payload.optString("title", "CloudCLI")).put("code", eventCode)
                                    .put("completed", payload.optString("body").contains("Task completed"));
                            }
                        }
                    }
                    prefs.edit().putLong("cursor", event.getLong("id")).commit();
                }
                if (running) prefs.edit().putLong("cursor", result.getLong("cursor")).commit();
                if (running) {
                    try { liveTask.update(snapshot, base, liveOutcome); }
                    catch (RuntimeException unavailable) { liveTask.clear(); }
                    if (!running) liveTask.clear();
                }
                failures = 0;
                updateStatus("已连接，等待任务完成或需要确认");
            } catch (Exception ignored) {
                liveTask.clear();
                if (running) {
                    updateStatus("连接中断，正在重连…");
                    try { Thread.sleep(Math.min(60_000, 2_000L << Math.min(failures++, 5))); }
                    catch (InterruptedException stopped) { break; }
                }
            } finally {
                if (request != null) request.disconnect();
                connection = null;
            }
        }
        liveTask.clear();
        if (running) { running = false; stopForeground(true); stopSelf(); }
    }

    private boolean showTask(JSONObject payload, String base) throws Exception {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) {
            preferences(this).edit().putBoolean("enabled", false).apply();
            running = false; stopForeground(true); stopSelf(); return false;
        }
        JSONObject data = payload.optJSONObject("data");
        if (data == null) data = new JSONObject();
        String session = data.optString("sessionId", "");
        if ("null".equals(session)) session = "";
        String tag = data.optString("tag", "cloudcli");
        String eventId = data.optString("eventId", tag);
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .setData(Uri.parse("cloudcli-notification:" + Uri.encode(eventId)))
            .putExtra("notificationServer", base).putExtra("notificationSession", session);
        PendingIntent target = PendingIntent.getActivity(this, eventId.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String title = payload.optString("title", "CloudCLI");
        String body = payload.optString("body", "");
        if (Locale.getDefault().getLanguage().startsWith("zh")) {
            String code = data.optString("code", "");
            if ("run.stopped".equals(code)) body = body.contains("Task completed") ? "任务已完成" : "任务已结束";
            else if ("permission.required".equals(code)) body = "需要你确认，请打开会话处理";
            else if ("run.failed".equals(code)) body = "任务执行失败，请查看会话";
            else if ("run.background_completed".equals(code)) body = "后台任务已完成";
            else if ("notification.test".equals(code)) body = "测试通知：任务提醒已开启";
        }
        manager.notify(tag, 1, new Notification.Builder(this, TASKS)
            .setSmallIcon(ai.cloudcli.mobile.R.drawable.notification_icon).setContentTitle(title).setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body)).setContentIntent(target).setAutoCancel(true)
            .setCategory("permission.required".equals(data.optString("code")) ? Notification.CATEGORY_REMINDER : Notification.CATEGORY_STATUS).build());
        return true;
    }

    private static String read(InputStream input) throws Exception {
        try (InputStream stream = input; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = stream.read(buffer)) != -1) {
                if (bytes.size() + count > 512 * 1024) throw new IllegalStateException("Notification response too large");
                bytes.write(buffer, 0, count);
            }
            return new String(bytes.toByteArray(), "UTF-8");
        }
    }

    // Also invoked by Android 15+ when foreground data-sync time is exhausted.
    public void onTimeout(int startId, int foregroundServiceType) { disable(this); stopSelf(); }

    @Override public void onDestroy() {
        running = false;
        if (connection != null) connection.disconnect();
        if (worker != null) worker.interrupt();
        liveTask.clear();
        stopForeground(true);
        super.onDestroy();
    }
}
