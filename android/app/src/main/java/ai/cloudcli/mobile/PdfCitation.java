package ai.cloudcli.mobile;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.Executor;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class PdfCitation {
    private static final Pattern PAGE = Pattern.compile("(?:^|&)page=([1-9][0-9]{0,8})(?:&|$)");
    private static final long MAX_BYTES = 50L * 1024 * 1024;

    static boolean matches(Uri uri) {
        String path = uri.getPath();
        if (!"https".equalsIgnoreCase(uri.getScheme()) || path == null) return false;
        return path.toLowerCase(Locale.ROOT).endsWith(".pdf")
                || ("arxiv.org".equalsIgnoreCase(uri.getHost()) && path.startsWith("/pdf/"));
    }

    private static int requestedPage(Uri uri) {
        String fragment = uri.getFragment();
        Matcher match = PAGE.matcher(fragment == null ? "" : fragment);
        return match.find() ? Integer.parseInt(match.group(1)) : 1;
    }

    static Dialog open(Activity activity, Uri uri, Executor worker) {
        Dialog dialog = new Dialog(activity, android.R.style.Theme_Material_Light_NoActionBar);
        LinearLayout layout = new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);
        ImageView image = new ImageView(activity);
        image.setScaleType(ImageView.ScaleType.FIT_CENTER);
        TextView status = new TextView(activity);
        status.setPadding(24, 16, 24, 16);
        status.setText("正在打开 PDF…");
        LinearLayout controls = new LinearLayout(activity);
        Button close = button(activity, controls, "返回对话");
        Button previous = button(activity, controls, "上一页");
        Button next = button(activity, controls, "下一页");
        layout.addView(controls);
        layout.addView(status);
        layout.addView(image, new LinearLayout.LayoutParams(-1, 0, 1));
        dialog.setContentView(layout);

        PdfRenderer[] renderer = {null};
        int[] page = {requestedPage(uri) - 1};
        Runnable showPage = () -> {
            PdfRenderer pdf = renderer[0];
            if (pdf == null) return;
            int total = pdf.getPageCount();
            page[0] = Math.max(0, Math.min(page[0], total - 1));
            try (PdfRenderer.Page current = pdf.openPage(page[0])) {
                float scale = 1440f / Math.max(current.getWidth(), current.getHeight());
                Bitmap bitmap = Bitmap.createBitmap(Math.max(1, Math.round(current.getWidth() * scale)),
                        Math.max(1, Math.round(current.getHeight() * scale)), Bitmap.Config.ARGB_8888);
                bitmap.eraseColor(Color.WHITE);
                current.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                image.setImageBitmap(bitmap);
                status.setText("第 " + (page[0] + 1) + " / " + total + " 页");
            } catch (RuntimeException | OutOfMemoryError error) {
                image.setImageDrawable(null);
                status.setText("这一页无法显示");
            }
            previous.setEnabled(page[0] > 0);
            next.setEnabled(page[0] + 1 < total);
        };
        previous.setEnabled(false);
        next.setEnabled(false);
        previous.setOnClickListener(view -> { page[0]--; showPage.run(); });
        next.setOnClickListener(view -> { page[0]++; showPage.run(); });
        close.setOnClickListener(view -> dialog.dismiss());
        dialog.setOnDismissListener(ignored -> {
            image.setImageDrawable(null);
            if (renderer[0] != null) renderer[0].close();
            renderer[0] = null;
        });
        dialog.show();

        worker.execute(() -> {
            PdfRenderer loaded = null;
            File file = null;
            try {
                file = File.createTempFile("citation-", ".pdf", activity.getCacheDir());
                download(uri, file);
                ParcelFileDescriptor descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
                try {
                    loaded = new PdfRenderer(descriptor);
                } catch (IOException | RuntimeException error) {
                    descriptor.close();
                    throw error;
                }
            } catch (IOException | RuntimeException error) {
                activity.runOnUiThread(() -> {
                    if (dialog.isShowing()) status.setText("无法读取 PDF，请检查网络或全文访问权限");
                });
            } finally {
                if (file != null) file.delete();
            }
            if (loaded == null) return;
            PdfRenderer document = loaded;
            activity.runOnUiThread(() -> {
                if (!dialog.isShowing()) {
                    document.close();
                    return;
                }
                renderer[0] = document;
                showPage.run();
            });
        });
        return dialog;
    }

    private static Button button(Activity activity, LinearLayout parent, String label) {
        Button button = new Button(activity);
        button.setText(label);
        parent.addView(button);
        return button;
    }

    private static void download(Uri uri, File file) throws IOException {
        URL url = new URL(uri.buildUpon().fragment(null).build().toString());
        for (int redirect = 0; redirect < 6; redirect++) {
            if (!"https".equals(url.getProtocol()) || url.getUserInfo() != null) {
                throw new IOException("Invalid PDF URL");
            }
            HttpURLConnection connection = (HttpURLConnection) url.openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(15000);
            connection.setRequestProperty("Accept", "application/pdf");
            try {
                int status = connection.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String location = connection.getHeaderField("Location");
                    if (location == null) throw new IOException("Missing PDF redirect");
                    url = new URL(url, location);
                    continue;
                }
                if (status != 200 || connection.getContentLengthLong() > MAX_BYTES) {
                    throw new IOException("PDF unavailable");
                }
                try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(file)) {
                    byte[] buffer = new byte[16384];
                    long total = 0;
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        total += count;
                        if (total > MAX_BYTES) throw new IOException("PDF too large");
                        output.write(buffer, 0, count);
                    }
                }
                return;
            } finally {
                connection.disconnect();
            }
        }
        throw new IOException("Too many PDF redirects");
    }
}
