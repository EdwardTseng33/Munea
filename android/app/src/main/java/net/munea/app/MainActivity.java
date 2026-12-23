package net.munea.app;

import android.os.Build;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.WindowManager;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // 別的 App 蓋在沐寧上面騙點擊的防護（2026-12-17 資安檢測 4.1.5.1.3）
    private final OverlayGuard overlayGuard = new OverlayGuard();

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // App 自帶的原生小外掛要在橋建立前登記（2026-11-08 通話中螢幕不睡）
        registerPlugin(KeepAwakePlugin.class);
        // 通知被關掉時，「到手機設定打開」要能直接跳到沐寧的通知設定頁（2026-11-20 提醒流程）
        registerPlugin(NotificationSettingsPlugin.class);
        // 收沐寧主機推過來的通知：緊急聯絡人警訊（2026-12-23）
        registerPlugin(PushPlugin.class);
        if (savedInstanceState != null) PushPlugin.forgetHandledTap(getIntent());
        // Google Play 付款：外掛名稱跟 iPhone 一樣叫 Store，網頁層 store.js 兩邊共用（2026-12-16）
        registerPlugin(StorePlugin.class);
        // 本機資料加密儲存：要趕在網頁載入前掛好（2026-12-16 資安檢測 4.1.2.3.6）
        registerPlugin(SecureStorePlugin.class);
        // 舊版留在 WebView 的明碼殘留：要在 WebView 建立之前刪（2026-12-17）
        SecureStorePlugin.purgeLegacyStoreIfPending(this);
        // 健康、用藥、個資、購買這些頁不給截圖（2026-12-17 資安檢測 4.1.2.3.9）
        registerPlugin(ScreenGuardPlugin.class);
        // 手錶、手環的健康資料：外掛名稱跟 iPhone 一樣叫 Health，網頁層 health.js 兩邊共用（2026-12-22）。
        // Google 的健康平台要 Android 9 以上；更舊的手機不登記，網頁層就不會出現連接入口。
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            registerPlugin(HealthPlugin.class);
        }
        // 匯出個人資料、分享就診摘要：安卓的網頁元件沒有下載與分享，要由系統畫面來做（2026-12-22）
        registerPlugin(SaveFilePlugin.class);
        super.onCreate(savedInstanceState);
        // App 切換畫面的縮圖不帶出健康、用藥這些內容（2026-12-16 資安檢測 4.1.2.3.9 基準 2）。
        // Android 13 起系統有專用開關：只關「切換畫面的自動截圖」，使用者自己截圖不受影響。
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            setRecentsScreenshotEnabled(false);
        }
        overlayGuard.protect(this);
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        overlayGuard.onTouch(this, event);
        return super.dispatchTouchEvent(event);
    }

    @Override
    public void onPause() {
        // Android 12 以下沒有那個開關：離開前景的這段時間把視窗標成不可擷取，縮圖就是空白的；
        // 回到前景（onResume）立刻拿掉，使用者在 App 裡照樣可以自己截圖。
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
        super.onPause();
    }

    @Override
    public void onResume() {
        super.onResume();
        // 敏感頁開著時（ScreenGuardPlugin 設的）不能拿掉，否則回到前景就又能截圖了（2026-12-17）
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU && !ScreenGuardPlugin.isPageSecure()) {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
    }
}
