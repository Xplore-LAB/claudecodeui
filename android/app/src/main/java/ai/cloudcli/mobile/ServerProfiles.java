package ai.cloudcli.mobile;

import android.content.SharedPreferences;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Saved server addresses and the last selected address, local to this app installation. */
final class ServerProfiles {
    private static final String PROFILES = "serverProfiles";
    private static final String ACTIVE_URL = "serverUrl";
    private final SharedPreferences preferences;
    private final LinkedHashMap<String, Profile> profiles = new LinkedHashMap<>();
    private String activeUrl;

    static final class Profile {
        final String url;
        final String name;
        final String recentSessionTitle;
        final SshConnection ssh;

        Profile(String url, String name) {
            this(url, name, "", null);
        }

        Profile(String url, String name, String recentSessionTitle, SshConnection ssh) {
            this.url = url;
            this.name = name;
            this.recentSessionTitle = recentSessionTitle;
            this.ssh = ssh;
        }

        String label() {
            return name.isEmpty() ? displayAddress() : name;
        }

        String displayAddress() {
            return ssh == null ? URI.create(url).getAuthority() : "SSH · " + ssh.displayAddress();
        }

        Profile withRecentSession(String title) {
            return new Profile(url, name, title, ssh);
        }
    }

    ServerProfiles(SharedPreferences preferences) {
        this.preferences = preferences;
        try {
            JSONArray saved = new JSONArray(preferences.getString(PROFILES, "[]"));
            for (int i = 0; i < saved.length(); i++) {
                JSONObject entry = saved.optJSONObject(i);
                if (entry == null) continue;
                try {
                    String url = normalizeUrl(entry.optString("url"));
                    if (url == null) continue;
                    SshConnection ssh = entry.has("ssh") ? SshConnection.fromJson(entry.getJSONObject("ssh")) : null;
                    if (ssh != null && !ssh.ownsLocalUrl(URI.create(url))) continue;
                    profiles.put(url, new Profile(url, entry.optString("name"), entry.optString("recentSessionTitle"), ssh));
                } catch (IllegalArgumentException | JSONException invalidEntry) {
                    // A damaged profile must not prevent recovery of the remaining servers.
                }
            }
        } catch (JSONException ignored) {
            // The selected address can still recover a damaged or missing list.
        }

        String previousUrl = preferences.getString(ACTIVE_URL, "");
        String normalized = normalizeUrl(previousUrl);
        // Do not treat a missing SSH profile as an ordinary loopback HTTP server.
        activeUrl = normalized == null || (preferences.getBoolean("activeSshProfile", false)
                && (!profiles.containsKey(normalized) || profiles.get(normalized).ssh == null)) ? "" : normalized;
        if (!activeUrl.isEmpty() && !profiles.containsKey(activeUrl)) {
            profiles.put(activeUrl, new Profile(activeUrl, ""));
            persist();
        } else if (!previousUrl.equals(activeUrl)) {
            persist();
        }
    }

    static String normalizeUrl(String input) {
        try {
            URI address = new URI(input.trim()).normalize();
            String scheme = address.getScheme();
            String host = address.getHost();
            if (scheme == null || host == null || address.getRawUserInfo() != null
                    || address.getRawQuery() != null || address.getRawFragment() != null) return null;
            scheme = scheme.toLowerCase(Locale.ROOT);
            if (!"http".equals(scheme) && !"https".equals(scheme)) return null;
            int port = address.getPort();
            if (port == 0 || port > 65535) return null;
            String portSuffix = port == -1 || port == ("https".equals(scheme) ? 443 : 80) ? "" : ":" + port;
            String path = address.getRawPath();
            if (!path.endsWith("/")) path += "/";
            return scheme + "://" + host.toLowerCase(Locale.ROOT) + portSuffix + path;
        } catch (URISyntaxException invalid) {
            return null;
        }
    }

    List<Profile> list() { return new ArrayList<>(profiles.values()); }
    Profile get(String url) { return profiles.get(url); }
    String selectedUrl() { return activeUrl; }

    void save(Profile profile, Profile previous, boolean select) {
        if (previous != null && !previous.url.equals(profile.url)) profiles.remove(previous.url);
        Profile current = profiles.get(profile.url);
        profiles.put(profile.url, current == null ? profile : profile.withRecentSession(current.recentSessionTitle));
        if (select || previous != null && previous.url.equals(activeUrl)) activeUrl = profile.url;
        persist();
    }

    void select(Profile profile) {
        activeUrl = profile.url;
        persist();
    }

    void setRecentSession(String url, String title) {
        Profile profile = profiles.get(url);
        if (profile == null || profile.recentSessionTitle.equals(title)) return;
        profiles.put(url, profile.withRecentSession(title));
        persist();
    }

    Profile pinSshHost(Profile expected, String fingerprint) {
        Profile current = profiles.get(expected.url);
        if (current == null || current.ssh == null || current.ssh != expected.ssh || !current.ssh.fingerprint.isEmpty()) return null;
        Profile trusted = new Profile(current.url, current.name, current.recentSessionTitle, current.ssh.withFingerprint(fingerprint));
        profiles.put(trusted.url, trusted);
        persist();
        return trusted;
    }

    void remove(Profile profile) {
        profiles.remove(profile.url);
        if (profile.url.equals(activeUrl)) activeUrl = "";
        persist();
    }

    private void persist() {
        JSONArray saved = new JSONArray();
        try {
            for (Profile profile : profiles.values()) {
                JSONObject entry = new JSONObject().put("url", profile.url).put("name", profile.name)
                        .put("recentSessionTitle", profile.recentSessionTitle);
                if (profile.ssh != null) entry.put("ssh", profile.ssh.toJson());
                saved.put(entry);
            }
        } catch (JSONException impossible) {
            throw new IllegalStateException("Unable to store server profiles", impossible);
        }
        Profile active = profiles.get(activeUrl);
        preferences.edit().putString(PROFILES, saved.toString()).putString(ACTIVE_URL, activeUrl)
                .putBoolean("activeSshProfile", active != null && active.ssh != null).apply();
    }
}
