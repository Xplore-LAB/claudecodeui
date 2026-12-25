package ai.cloudcli.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import java.util.Locale;
import org.json.JSONObject;

/** One silent promoted notification for the selected server's most relevant task. */
final class LiveTaskNotification {
    private static final String CHANNEL = "cloudcli-live-task";
    private static final int ID = 43;
    private static final long REFRESH = 4 * 60_000L;
    private static final long EXPIRES = 10 * 60_000L;
    private static final long RESULT_TIME = 15_000L;
    private final Context context;
    private final NotificationManager manager;
    private String signature = "";
    private String activeSession = "";
    private long lastPost;
    private long resultUntil;
    private long xiaomiCheckedAt;
    private boolean xiaomiAllowed;

    LiveTaskNotification(Context context) {
        this.context = context;
        manager = context.getSystemService(NotificationManager.class);
        boolean zh = chinese();
        NotificationChannel channel = new NotificationChannel(CHANNEL, zh ? "任务实况" : "Live tasks",
            NotificationManager.IMPORTANCE_DEFAULT);
        channel.setSound(null, null);
        channel.enableVibration(false);
        manager.createNotificationChannel(channel);
    }

    boolean supported() {
        if (!manager.areNotificationsEnabled()
            || manager.getNotificationChannel(CHANNEL).getImportance() < NotificationManager.IMPORTANCE_LOW) return false;
        return canPromote() || canUseXiaomiFocus();
    }

    private boolean canPromote() {
        if (Build.VERSION.SDK_INT < 36) return false;
        try {
            return Boolean.TRUE.equals(NotificationManager.class.getMethod("canPostPromotedNotifications").invoke(manager));
        } catch (ReflectiveOperationException | RuntimeException unavailable) {
            return false;
        }
    }

    private synchronized boolean canUseXiaomiFocus() {
        String vendor = (Build.MANUFACTURER + " " + Build.BRAND).toLowerCase(Locale.ROOT);
        if (!vendor.contains("xiaomi") && !vendor.contains("redmi") && !vendor.contains("poco")) return false;
        long now = SystemClock.elapsedRealtime();
        if (xiaomiCheckedAt != 0 && now - xiaomiCheckedAt < 60_000) return xiaomiAllowed;
        xiaomiCheckedAt = now;
        try {
            if (Settings.System.getInt(context.getContentResolver(), "notification_focus_protocol", 0) < 1) {
                return xiaomiAllowed = false;
            }
            Bundle args = new Bundle();
            args.putString("package", context.getPackageName());
            Bundle result = context.getContentResolver().call(
                Uri.parse("content://miui.statusbar.notification.public"), "canShowFocus", null, args);
            return xiaomiAllowed = result != null && result.getBoolean("canShowFocus");
        } catch (RuntimeException unavailable) {
            return xiaomiAllowed = false;
        }
    }

    synchronized void update(JSONObject snapshot, String base, JSONObject outcome) {
        if (snapshot == null || !supported()) {
            clear();
            return;
        }
        JSONObject task = snapshot.optJSONObject("task");
        boolean zh = chinese();
        long now = SystemClock.elapsedRealtime();
        if (task == null) {
            String completedSession = outcome == null ? "" : outcome.optString("sessionId", "");
            if (!activeSession.isEmpty() && activeSession.equals(completedSession)) {
                boolean failed = "run.failed".equals(outcome.optString("code"));
                boolean completed = outcome.optBoolean("completed") || "run.background_completed".equals(outcome.optString("code"));
                String chip = failed ? (zh ? "失败" : "Failed") : completed
                    ? (zh ? "完成" : "Done") : (zh ? "已结束" : "Ended");
                post(base, activeSession, outcome.optString("sessionName", "CloudCLI"), chip, chip, 0, RESULT_TIME);
                activeSession = "";
                resultUntil = now + RESULT_TIME;
            } else if (now >= resultUntil) {
                clear();
            }
            return;
        }

        String session = task.optString("sessionId", "");
        if (session.isEmpty()) { clear(); return; }
        boolean waiting = task.optBoolean("waiting");
        int count = snapshot.optInt("count", 1);
        String title = task.optString("title", "CloudCLI");
        String chip = waiting ? (zh ? "待确认" : "Waiting") : (zh ? "运行中" : "Running");
        String body = chip + (count > 1 ? (zh ? " · " + count + " 个活跃会话" : " · " + count + " active sessions") : "");
        long startedAt = task.optLong("startedAt", 0);
        String next = base + "\n" + session + "\n" + title + "\n" + body + "\n" + startedAt;
        if (next.equals(signature) && now - lastPost < REFRESH) return;
        long serverTime = snapshot.optLong("serverTime", 0);
        long elapsed = serverTime >= startedAt && startedAt > 0 ? serverTime - startedAt : 0;
        long clockStart = !waiting && startedAt > 0 ? Math.max(1, System.currentTimeMillis() - elapsed) : 0;
        post(base, session, title, body, chip, clockStart, EXPIRES);
        signature = next;
        lastPost = now;
        activeSession = session;
        resultUntil = 0;
    }

    private void post(String base, String session, String title, String body, String chip, long clockStart, long timeout) {
        Intent open = new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .setData(Uri.parse("cloudcli-live:" + Uri.encode(base + "\n" + session)))
            .putExtra("notificationServer", base).putExtra("notificationSession", session);
        PendingIntent click = PendingIntent.getActivity(context, ID, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Icon icon = Icon.createWithResource(context, R.drawable.notification_icon);
        Notification.Builder builder = new Notification.Builder(context, CHANNEL)
            .setSmallIcon(icon).setContentTitle(title).setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setCategory(Notification.CATEGORY_STATUS).setContentIntent(click)
            .setOnlyAlertOnce(true).setOngoing(true).setTimeoutAfter(timeout)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setShowWhen(clockStart > 0);
        if (clockStart > 0) builder.setWhen(clockStart).setUsesChronometer(true);
        Bundle extras = new Bundle();
        extras.putBoolean("android.requestPromotedOngoing", true);
        if (Build.VERSION.SDK_INT >= 36 && clockStart == 0) {
            try {
                Notification.Builder.class.getMethod("setShortCriticalText", CharSequence.class).invoke(builder, chip);
            } catch (ReflectiveOperationException | RuntimeException unavailable) {
                // The normal content text still conveys the status.
            }
        }
        if (canUseXiaomiFocus()) addXiaomiTemplate(extras, icon, chip);
        builder.addExtras(extras);
        manager.notify(ID, builder.build());
    }

    private static void addXiaomiTemplate(Bundle extras, Icon icon, String chip) {
        try {
            // Use generic text for the OEM template because it can also appear on the lock screen.
            JSONObject picture = new JSONObject().put("type", 1).put("pic", "miui.focus.pic_icon");
            JSONObject area = new JSONObject().put("type", 1).put("picInfo", picture)
                .put("textInfo", new JSONObject().put("title", chip));
            JSONObject island = new JSONObject().put("islandProperty", 1)
                .put("bigIslandArea", new JSONObject().put("imageTextInfoLeft", area))
                .put("smallIslandArea", new JSONObject().put("picInfo", picture));
            JSONObject template = new JSONObject().put("protocol", 1).put("business", "cloudcli_live_task")
                .put("updatable", true).put("enableFloat", false).put("aodTitle", chip)
                .put("param_island", island)
                .put("baseInfo", new JSONObject().put("type", 2).put("title", "CloudCLI").put("content", chip));
            extras.putString("miui.focus.param", new JSONObject().put("param_v2", template).toString());
            Bundle icons = new Bundle();
            icons.putParcelable("miui.focus.pic_icon", icon);
            extras.putBundle("miui.focus.pics", icons);
        } catch (org.json.JSONException ignored) {
            // Optional vendor metadata must not interrupt the standard notification.
        }
    }

    synchronized boolean isTracking(String session) {
        return !activeSession.isEmpty() && activeSession.equals(session);
    }

    synchronized void clear() {
        if (!signature.isEmpty() || resultUntil != 0) manager.cancel(ID);
        signature = "";
        activeSession = "";
        resultUntil = 0;
    }

    private static boolean chinese() { return Locale.getDefault().getLanguage().startsWith("zh"); }
}
