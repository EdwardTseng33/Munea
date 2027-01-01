package net.munea.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

/**
 * 使用者在「健康資料同步」（Health Connect）裡問「沐寧拿這些資料做什麼」時，系統會打開這裡（2026-12-22）。
 * 平台規定要有，沒有就不能申請讀取權限。直接帶去官網的隱私說明，跟 App 裡、商店上是同一份，不另外寫一份。
 *
 * 這個入口對外開放（系統要叫得到），所以不讀呼叫者帶來的任何內容，只會打開下面這個固定網址。
 */
public class HealthPrivacyActivity extends Activity {
    private static final String PRIVACY_URL = "https://app.munea.net/privacy.html";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(PRIVACY_URL)));
        } catch (Exception e) {
            // 手機沒有瀏覽器：打開 App，裡面也看得到同一份
            startActivity(new Intent(this, MainActivity.class));
        }
        finish();
    }
}
