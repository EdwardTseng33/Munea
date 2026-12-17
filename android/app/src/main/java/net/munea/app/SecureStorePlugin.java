package net.munea.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.webkit.JavascriptInterface;

import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.Key;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;

import javax.crypto.AEADBadTagException;
import javax.crypto.BadPaddingException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * 手機端本機資料加密儲存（資安檢測 4.1.2.3.6／4.1.2.3.14 · 2026-12-16）。
 *
 * 網頁層的 localStorage 在安裝版會被 web/src/secure-store.js 換成記憶體替身，
 * 每一次寫入都交到這裡：用 AES-256-GCM 加密後才寫進 App 私有、且不進系統備份的資料夾。
 *
 * 金鑰兩層：
 *  - 資料金鑰：SecureRandom 產生的 256 位元隨機金鑰，只存在記憶體；落地前先被下面那把包起來。
 *  - 包裝金鑰：Android Keystore 產生、不能匯出的 AES-256-GCM 金鑰。
 * 分兩層是因為 Keystore 每做一次加解密都要跨行程，開 App 時幾十筆資料一筆一筆解會慢；
 * 包一層之後開 App 只問 Keystore 一次。
 *
 * 這裡不寫任何紀錄（log），資料與金鑰都不會出現在系統日誌。
 */
@CapacitorPlugin(name = "SecureStore")
public class SecureStorePlugin extends Plugin {

    @Override
    public void load() {
        // 外掛的 load() 在橋載入網頁之前就會跑（Bridge：registerAllPlugins → loadWebView），
        // 所以網頁第一支程式執行時 window.MuneaVaultNative 已經在了。
        Vault vault = new Vault(getContext().getApplicationContext());
        getBridge().getWebView().addJavascriptInterface(vault, "MuneaVaultNative");
    }

    private static final String PURGE_FLAG = "purge-legacy";
    private static boolean purgeChecked = false;

    /**
     * 舊版留在 WebView 本機儲存區的明碼，搬進加密儲存後還會殘留在 WebView 的舊資料庫檔裡。
     * 網頁層搬完會留一個記號；下一次開 App、WebView 還沒建立之前，在這裡把那個舊資料庫資料夾整個刪掉。
     * 一定要在 WebView 建立之前呼叫（MainActivity.onCreate 的 super 之前），
     * 而且同一個程序只做一次——WebView 起來之後不能動它正在用的檔。
     */
    static synchronized void purgeLegacyStoreIfPending(Context context) {
        if (purgeChecked) return;
        purgeChecked = true;
        try {
            Context app = context.getApplicationContext();
            File flag = new File(new File(app.getNoBackupFilesDir(), Vault.DIR_NAME), PURGE_FLAG);
            if (!flag.exists()) return;
            File legacy = new File(app.getDir("webview", Context.MODE_PRIVATE), "Default/Local Storage");
            deleteTree(legacy);
            if (!legacy.exists()) {
                //noinspection ResultOfMethodCallIgnored
                flag.delete();
            }
        } catch (Exception ignored) {}
    }

    private static void deleteTree(File target) {
        File[] children = target.listFiles();
        if (children != null) {
            for (File child : children) deleteTree(child);
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    static final class Vault {
        private static final String KEYSTORE = "AndroidKeyStore";
        private static final String WRAP_ALIAS = "munea.vault.wrap.v1";
        private static final String DIR_NAME = "munea_vault";
        private static final String KEY_FILE = "data.key";
        private static final String ITEM_SUFFIX = ".bin";
        private static final String TRANSFORMATION = "AES/GCM/NoPadding";
        private static final int TAG_BITS = 128;
        private static final int IV_BYTES = 12;
        private static final String UNUSABLE = "{\"v\":1,\"ok\":false}";

        private static String unusable(String why) {
            try {
                JSONObject out = new JSONObject();
                out.put("v", 1);
                out.put("ok", false);
                out.put("why", why == null ? "" : why);
                return out.toString();
            } catch (Exception e) {
                return UNUSABLE;
            }
        }

        private final File dir;
        private final SecureRandom random = new SecureRandom();
        private SecretKey dataKey;
        private boolean prepared;

        Vault(Context context) {
            // getNoBackupFilesDir：系統備份與換機轉移都不會帶走這個資料夾
            this.dir = new File(context.getNoBackupFilesDir(), DIR_NAME);
        }

        /** 開 App 時叫一次：把所有資料解密後一次交給網頁層。解不開就回 ok=false，網頁層這一輪只放記憶體。 */
        @JavascriptInterface
        public synchronized String load() {
            try {
                if (!prepare()) return unusable("not-ready");
                JSONObject items = new JSONObject();
                File[] files = dir.listFiles();
                if (files != null) {
                    for (File file : files) {
                        if (!file.isFile() || !file.getName().endsWith(ITEM_SUFFIX)) continue;
                        try {
                            JSONObject entry = new JSONObject(new String(decrypt(dataKey, readFile(file)), StandardCharsets.UTF_8));
                            items.put(entry.getString("k"), entry.getString("v"));
                        } catch (BadPaddingException | org.json.JSONException broken) {
                            // 這個檔解不開或格式壞了，留著也用不了
                            //noinspection ResultOfMethodCallIgnored
                            file.delete();
                        }
                    }
                }
                JSONObject out = new JSONObject();
                out.put("v", 1);
                out.put("ok", true);
                out.put("items", items);
                return out.toString();
            } catch (Exception e) {
                // 只回例外的類別名稱當原因代號，方便查問題；不含任何資料
                return unusable(e.getClass().getSimpleName());
            }
        }

        @JavascriptInterface
        public synchronized void set(String key, String value) {
            if (key == null || value == null) return;
            try {
                if (!prepare()) return;
                JSONObject entry = new JSONObject();
                entry.put("k", key);
                entry.put("v", value);
                writeFileAtomic(itemFile(key), encryptWithRandomIv(dataKey, entry.toString().getBytes(StandardCharsets.UTF_8)));
            } catch (Exception ignored) {
                // 寫不進去就算了：不退回明碼儲存
            }
        }

        @JavascriptInterface
        public synchronized void remove(String key) {
            if (key == null) return;
            try {
                //noinspection ResultOfMethodCallIgnored
                itemFile(key).delete();
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public synchronized void clear() {
            wipeItems();
        }

        /** 網頁層把舊版明碼搬進來之後叫一次：留記號，下一次開 App 時刪掉 WebView 的舊資料庫檔。 */
        @JavascriptInterface
        public synchronized void purgeLegacy() {
            try {
                if (!prepare()) return;
                //noinspection ResultOfMethodCallIgnored
                new File(dir, PURGE_FLAG).createNewFile();
            } catch (Exception ignored) {}
        }

        // ── 金鑰 ──────────────────────────────────────────────

        private boolean prepare() throws Exception {
            if (prepared) return dataKey != null;
            prepared = true;
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("vault dir");

            KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
            keyStore.load(null);
            SecretKey wrapKey = null;
            if (keyStore.containsAlias(WRAP_ALIAS)) {
                Key existing = keyStore.getKey(WRAP_ALIAS, null);
                if (existing instanceof SecretKey) wrapKey = (SecretKey) existing;
            }
            File keyFile = new File(dir, KEY_FILE);

            if (wrapKey != null && keyFile.isFile()) {
                try {
                    dataKey = new SecretKeySpec(decrypt(wrapKey, readFile(keyFile)), "AES");
                    return true;
                } catch (BadPaddingException mismatch) {
                    // 金鑰檔跟 Keystore 那把對不上（例如資料夾是從別台手機搬來的）：舊資料確定解不開，往下重建
                }
            }

            // 走到這裡＝第一次使用，或金鑰確定不見了。舊的加密檔已經沒有鑰匙能開，清掉後重新開始。
            wipeItems();
            if (wrapKey == null) {
                KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
                generator.init(new KeyGenParameterSpec.Builder(
                        WRAP_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .build());
                wrapKey = generator.generateKey();
            }
            byte[] raw = new byte[32];
            random.nextBytes(raw);
            writeFileAtomic(keyFile, encryptWithKeystoreIv(wrapKey, raw));
            dataKey = new SecretKeySpec(raw, "AES");
            return true;
        }

        // ── 加解密：AES-256-GCM，檔案內容＝12 位元組初始向量＋密文（含 128 位元驗證碼） ──────────

        /** 資料金鑰（軟體金鑰）：初始向量每次用 SecureRandom 重新產生。 */
        private byte[] encryptWithRandomIv(SecretKey key, byte[] plain) throws Exception {
            byte[] iv = new byte[IV_BYTES];
            random.nextBytes(iv);
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            return join(iv, cipher.doFinal(plain));
        }

        /** Keystore 金鑰：初始向量由 Keystore 自己用系統安全亂數產生（不接受外面給的）。 */
        private byte[] encryptWithKeystoreIv(SecretKey key, byte[] plain) throws Exception {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            if (iv == null || iv.length != IV_BYTES) throw new IllegalStateException("iv");
            return join(iv, cipher.doFinal(plain));
        }

        private byte[] decrypt(SecretKey key, byte[] blob) throws Exception {
            if (blob.length <= IV_BYTES) throw new AEADBadTagException("short");
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, blob, 0, IV_BYTES));
            return cipher.doFinal(blob, IV_BYTES, blob.length - IV_BYTES);
        }

        private static byte[] join(byte[] iv, byte[] cipherText) {
            byte[] out = new byte[iv.length + cipherText.length];
            System.arraycopy(iv, 0, out, 0, iv.length);
            System.arraycopy(cipherText, 0, out, iv.length, cipherText.length);
            return out;
        }

        // ── 檔案 ──────────────────────────────────────────────

        /** 檔名用項目名稱的 SHA-256：檔名本身不透露存了什麼。 */
        private File itemFile(String key) throws Exception {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8));
            StringBuilder name = new StringBuilder(digest.length * 2 + ITEM_SUFFIX.length());
            for (byte b : digest) name.append(String.format("%02x", b & 0xff));
            return new File(dir, name.append(ITEM_SUFFIX).toString());
        }

        private void wipeItems() {
            File[] files = dir.listFiles();
            if (files == null) return;
            for (File file : files) {
                if (file.isFile() && (file.getName().endsWith(ITEM_SUFFIX) || file.getName().endsWith(".tmp"))) {
                    //noinspection ResultOfMethodCallIgnored
                    file.delete();
                }
            }
        }

        private static byte[] readFile(File file) throws IOException {
            byte[] data = new byte[(int) file.length()];
            try (FileInputStream in = new FileInputStream(file)) {
                int offset = 0;
                while (offset < data.length) {
                    int read = in.read(data, offset, data.length - offset);
                    if (read < 0) throw new IOException("short read");
                    offset += read;
                }
            }
            return data;
        }

        /** 先寫暫存檔再改名：寫到一半被關掉也不會留下半個檔。 */
        private static void writeFileAtomic(File target, byte[] data) throws IOException {
            File tmp = new File(target.getParentFile(), target.getName() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(data);
                out.getFD().sync();
            }
            if (!tmp.renameTo(target)) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
                throw new IOException("rename");
            }
        }
    }
}
