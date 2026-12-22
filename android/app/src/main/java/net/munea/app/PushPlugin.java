package net.munea.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;

/**
 * 收沐寧主機推過來的通知（2026-12-23）：緊急聯絡人警訊、你被設為緊急聯絡人。
 * iPhone 的同一件事在 NotifyPlugin.swift；網頁層由 web/src/notify-android.js 包成跟 iPhone 一樣的介面。
 *
 * · 使用者開了通知、也同意資料使用之後，網頁層才會叫 register；在那之前不向 Google 要代碼
 *   （AndroidManifest 把 Google 的「一開 App 就自動登記」關掉了）。
 * · 裝置代碼只交給網頁層送回沐寧主機，不寫進記錄檔、我們自己也不另存一份。
 * · 安裝檔沒帶 Google 的設定檔（google-services.json 不進公開程式庫）時安靜回報「沒設定」，App 照常能用。
 */
@CapacitorPlugin(name = "MuneaPush")
public class PushPlugin extends Plugin {

    /** 跟主機 engine/fcm_service.py 的 SAFETY_CHANNEL_ID、AndroidManifest 的預設頻道同一個名字。 */
    static final String CHANNEL_ID = "munea-safety";
    private static final String GOOGLE_MESSAGE_ID = "google.message_id";
    private static final String[] KEYS = { "eventId", "eventType", "resourceId", "deepLink" };

    private static volatile PushPlugin current;
    /** 自己正在要代碼時，系統也會通知一次「有新代碼」；同一個代碼不必送主機兩次。 */
    private volatile boolean registering = false;

    @Override
    public void load() {
        current = this;
    }

    /** App 開著時點通知、和點通知把 App 打開，都會走到這裡（BridgeActivity 啟動時也會把開啟的請求交過來一次）。 */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        publishOpened(intent);
    }

    @Override
    protected void handleOnDestroy() {
        if (current == this) current = null;
        super.handleOnDestroy();
    }

    @PluginMethod
    public void register(PluginCall call) {
        ensureChannel(call.getString("channelName", "Munea"), call.getString("channelDescription", ""));
        if (FirebaseApp.getApps(getContext()).isEmpty()) {
            registrationFailed(call, "not_configured");
            return;
        }
        registering = true;
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            registering = false;
            String token = task.isSuccessful() ? task.getResult() : null;
            if (token == null || token.isEmpty()) {
                Exception error = task.getException();
                registrationFailed(call, error == null ? "no_token" : String.valueOf(error.getMessage()));
                return;
            }
            call.resolve(tokenPayload(token).put("registered", true));
        });
    }

    /** 登出或關掉通知：把代碼作廢。手機沒開機時 Google 還替我們留著的通知，也就不會跳到下一個登入的人面前。 */
    @PluginMethod
    public void unregister(PluginCall call) {
        if (FirebaseApp.getApps(getContext()).isEmpty()) {
            call.resolve();
            return;
        }
        FirebaseMessaging.getInstance().deleteToken().addOnCompleteListener(task -> call.resolve());
    }

    private void registrationFailed(PluginCall call, String reason) {
        notifyListeners("registrationError", new JSObject().put("message", reason));
        call.resolve(new JSObject().put("registered", false).put("reason", reason));
    }

    private JSObject tokenPayload(String token) {
        return new JSObject()
            .put("token", token)
            .put("environment", "production")
            .put("bundleId", getContext().getPackageName())
            .put("appVersion", appVersion());
    }

    private String appVersion() {
        try {
            return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException error) {
            return "";
        }
    }

    private void ensureChannel(String name, String description) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, name, NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription(description);
        channel.enableVibration(true);
        getContext().getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    /**
     * App 被系統收掉後再打開，系統會把「當初開它的那個請求」原樣再給一次。那則通知早就點過了，
     * 不能再把人帶去同一頁（2026-12-23 模擬器抓到）。MainActivity 重建時呼叫。
     */
    static void forgetHandledTap(Intent intent) {
        if (intent != null) intent.removeExtra(GOOGLE_MESSAGE_ID);
    }

    /** 點通知打開 App：系統（或 PushService）把通知帶的資料放在開啟 App 的那個請求裡。 */
    private void publishOpened(Intent intent) {
        Bundle extras = intent == null ? null : intent.getExtras();
        if (extras == null || !extras.containsKey(GOOGLE_MESSAGE_ID) || !extras.containsKey("deepLink")) return;
        // 從「最近使用」回到 App 時，系統會把上次那個請求原封不動再給一次，不能當成又點了一次
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        intent.removeExtra(GOOGLE_MESSAGE_ID);
        notifyListeners("notificationOpened", eventPayload(extras::getString), true);
    }

    interface Reader { String get(String key); }

    static JSObject eventPayload(Reader reader) {
        JSObject payload = new JSObject().put("source", "remote").put("platform", "android");
        for (String key : KEYS) {
            String value = reader.get(key);
            if (value != null && !value.isEmpty()) payload.put(key, value);
        }
        return payload;
    }

    static Intent openIntent(Context context, String messageId, Reader reader) {
        Intent intent = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(GOOGLE_MESSAGE_ID, messageId == null ? "" : messageId);
        for (String key : KEYS) intent.putExtra(key, reader.get(key));
        return intent;
    }

    static void onNewToken(String token) {
        PushPlugin plugin = current;
        if (plugin != null && !plugin.registering) plugin.notifyListeners("remoteToken", plugin.tokenPayload(token), true);
    }

    static void onReceived(JSObject payload) {
        PushPlugin plugin = current;
        if (plugin != null) plugin.notifyListeners("notificationReceived", payload);
    }
}
