package net.munea.app;

import android.app.Activity;
import android.os.Build;
import android.view.MotionEvent;
import android.widget.Toast;

import java.util.Locale;

/**
 * 螢幕覆蓋攻擊的防護（資安檢測 4.1.5.1.3 · 2026-12-17）。
 *
 * 覆蓋攻擊：別的 App 在沐寧上面蓋一層看不見或假的畫面，騙使用者按下去（例如按到「購買」「允許」）。
 *
 * - Android 12 以上：請系統在沐寧顯示時，把其他 App 的浮動視窗全部藏起來（系統自己的視窗不受影響）。
 * - Android 11 以下沒有這個功能：使用者按下去的那一刻，如果系統回報「視窗被別的東西蓋住」，
 *   就跳出提醒。只提醒、不擋操作——長輩常裝護眼濾光這類也會蓋住畫面的 App，擋掉會變成整個 App 按不動。
 */
final class OverlayGuard {
    private static final long WARNING_INTERVAL_MS = 30_000L;
    private long lastWarningAt = 0L;

    void protect(Activity activity) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                activity.getWindow().setHideOverlayWindows(true);
            } catch (SecurityException ignored) {
                // 權限沒宣告成功時不讓 App 因此打不開；下面的提醒仍然有效
            }
        }
    }

    /** 每次觸控都會經過這裡；回傳值不影響觸控，照常往下送。 */
    void onTouch(Activity activity, MotionEvent event) {
        if (event == null || event.getActionMasked() != MotionEvent.ACTION_DOWN) return;
        if (!isObscured(event)) return;
        long now = System.currentTimeMillis();
        if (now - lastWarningAt < WARNING_INTERVAL_MS) return;
        lastWarningAt = now;
        Toast.makeText(activity, warningText(Locale.getDefault()), Toast.LENGTH_LONG).show();
    }

    static boolean isObscured(MotionEvent event) {
        int flags = event.getFlags();
        if ((flags & MotionEvent.FLAG_WINDOW_IS_OBSCURED) != 0) return true;
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                && (flags & MotionEvent.FLAG_WINDOW_IS_PARTIALLY_OBSCURED) != 0;
    }

    static String warningText(Locale locale) {
        String language = locale == null ? "" : locale.getLanguage();
        if ("zh".equals(language)) return "有其他 App 的畫面蓋在沐寧上面。登入或購買前，請先把它關掉。";
        if ("ja".equals(language)) return "ほかのアプリの画面が Munea の上に重なっています。ログインや購入の前に閉じてください。";
        return "Another app is drawing over Munea. Please close it before signing in or buying anything.";
    }
}
