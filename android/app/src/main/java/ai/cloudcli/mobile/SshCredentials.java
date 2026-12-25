package ai.cloudcli.mobile;

import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.nio.ByteBuffer;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Encrypts imported keys and passphrases at rest with a non-exportable Android Keystore key. */
final class SshCredentials implements AutoCloseable {
    static final int MAX_KEY_BYTES = 64 * 1024;
    private static final String KEY_ALIAS = "cloudcli-ssh-profile-credentials";
    private static final String ENTRY_PREFIX = "sshCredentials:";
    private static final int IV_LENGTH = 12;
    final byte[] privateKey;
    final byte[] passphrase;

    SshCredentials(byte[] privateKey, byte[] passphrase) {
        this.privateKey = privateKey;
        this.passphrase = passphrase;
    }

    boolean usesPassword() { return privateKey.length == 0; }

    private static synchronized SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(KEY_ALIAS, null);
        if (existing != null) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    void save(SharedPreferences preferences, String profile) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        cipher.updateAAD(profile.getBytes(UTF_8));
        byte[] clear = ByteBuffer.allocate(4 + privateKey.length + passphrase.length)
                .putInt(privateKey.length).put(privateKey).put(passphrase).array();
        try {
            byte[] sealed = cipher.doFinal(clear);
            byte[] record = ByteBuffer.allocate(IV_LENGTH + sealed.length).put(cipher.getIV()).put(sealed).array();
            preferences.edit().putString(ENTRY_PREFIX + profile, Base64.getEncoder().encodeToString(record)).apply();
        } finally {
            Arrays.fill(clear, (byte) 0);
        }
    }

    static SshCredentials load(SharedPreferences preferences, String profile) throws Exception {
        String stored = preferences.getString(ENTRY_PREFIX + profile, null);
        if (stored == null) throw new GeneralSecurityException("SSH key missing");
        byte[] record = Base64.getDecoder().decode(stored);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, record, 0, IV_LENGTH));
        cipher.updateAAD(profile.getBytes(UTF_8));
        byte[] clear = cipher.doFinal(record, IV_LENGTH, record.length - IV_LENGTH);
        try {
            ByteBuffer data = ByteBuffer.wrap(clear);
            int keyLength = data.getInt();
            if (keyLength < 0 || (keyLength == 0 && !data.hasRemaining()) || keyLength > MAX_KEY_BYTES || keyLength > data.remaining()) throw new GeneralSecurityException("Invalid SSH key record");
            byte[] privateKey = new byte[keyLength];
            byte[] passphrase = new byte[data.remaining() - keyLength];
            data.get(privateKey).get(passphrase);
            return new SshCredentials(privateKey, passphrase);
        } finally {
            Arrays.fill(clear, (byte) 0);
        }
    }

    static void remove(SharedPreferences preferences, String profile) {
        preferences.edit().remove(ENTRY_PREFIX + profile).apply();
    }

    @Override public void close() {
        Arrays.fill(privateKey, (byte) 0);
        Arrays.fill(passphrase, (byte) 0);
    }
}
