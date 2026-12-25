package ai.cloudcli.mobile;

import android.content.ContentResolver;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.webkit.MimeTypeMap;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

/** Streams an authenticated workspace file to the destination chosen on this device. */
final class WorkspaceDownload {
    private static final String BINARY_MIME_TYPE = "application/octet-stream";
    final String filename;
    final String mimeType;
    volatile long receivedBytes;
    volatile long totalBytes = -1;
    private final URL endpoint;
    private final String token;

    WorkspaceDownload(Uri endpoint, String token) throws IOException {
        this.endpoint = new URL(endpoint.toString());
        this.token = token;
        String path = endpoint.getQueryParameter("path");
        if (path == null) throw new IOException("Missing file path");
        filename = path.substring(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
        if (filename.trim().isEmpty() || ".".equals(filename) || "..".equals(filename)) {
            throw new IOException("Invalid file name");
        }
        int extensionStart = filename.lastIndexOf('.') + 1;
        String extension = extensionStart == 0 ? "" : filename.substring(extensionStart).toLowerCase(Locale.ROOT);
        String detectedType = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
        if (detectedType == null && "xlsx".equals(extension)) {
            detectedType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        }
        mimeType = detectedType == null ? BINARY_MIME_TYPE : detectedType;
    }

    String save(ContentResolver resolver, Uri destination) throws IOException {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) endpoint.openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(30000);
            connection.setRequestProperty("Accept-Encoding", "identity");
            if (!token.isEmpty()) connection.setRequestProperty("Authorization", "Bearer " + token);
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) {
                throw new IOException("Workspace request failed");
            }
            long fileSize = connection.getHeaderFieldLong("X-CloudCLI-File-Size", -1);
            totalBytes = fileSize >= 0 ? fileSize : connection.getContentLengthLong();
            try (InputStream source = connection.getInputStream();
                 OutputStream target = resolver.openOutputStream(destination, "w")) {
                if (target == null) throw new IOException("Unable to open selected file");
                byte[] buffer = new byte[65536];
                for (int length; (length = source.read(buffer)) != -1; ) {
                    receivedBytes += length;
                    target.write(buffer, 0, length);
                }
            }
            String serverType = connection.getContentType();
            if (!BINARY_MIME_TYPE.equals(mimeType) || serverType == null) return mimeType;
            String type = serverType.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
            return type.matches("[a-z0-9.+-]+/[a-z0-9.+-]+") ? type : mimeType;
        } catch (IOException | RuntimeException failed) {
            // ACTION_CREATE_DOCUMENT creates a new copy, so only our own incomplete output is removed.
            try { DocumentsContract.deleteDocument(resolver, destination); }
            catch (Exception ignored) { }
            throw failed;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
