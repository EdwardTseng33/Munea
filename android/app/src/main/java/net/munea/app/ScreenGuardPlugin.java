package net.munea.app;

import android.app.Activity;
import android.view.WindowManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 敏感畫面不給截圖、不給錄影（2026-12-17，資安檢測 4.1.2.3.9，L3）。
 *
 * 健康數值、用藥、個人資料、家人圈邀請碼、購買這幾頁打開時，網頁（src/screen-guard.js）
 * 會叫這支把視窗標成 FLAG_SECURE：系統截圖、螢幕錄影、投影出去都是黑畫面；
 * 離開這些頁就拿掉，其他頁使用者照樣可以截圖分享。
 *
 * 只動自己設的那一層：記住「目前頁面要不要保護」，回到前景時重新套用，
 * 讓 App 切換畫面那段（MainActivity 暫時加、再拿掉 FLAG_SECURE）不會把頁面保護一起拿掉。
 */
@CapacitorPlugin(name = "MuneaScreenGuard")
public class ScreenGuardPlugin extends Plugin {

    private static volatile boolean pageSecure = false;

    /** 給 MainActivity 用：回到前景時，目前頁面還要不要保持不可擷取。 */
    public static boolean isPageSecure() {
        return pageSecure;
    }

    @PluginMethod
    public void set(PluginCall call) {
        final boolean secure = Boolean.TRUE.equals(call.getBoolean("secure", false));
        pageSecure = secure;
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("no activity");
            return;
        }
        activity.runOnUiThread(() -> {
            apply(activity, secure);
            JSObject result = new JSObject();
            result.put("secure", secure);
            call.resolve(result);
        });
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        final Activity activity = getActivity();
        if (activity != null && pageSecure) {
            activity.runOnUiThread(() -> apply(activity, true));
        }
    }

    static void apply(Activity activity, boolean secure) {
        if (secure) {
            activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        } else {
            activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
    }
}
