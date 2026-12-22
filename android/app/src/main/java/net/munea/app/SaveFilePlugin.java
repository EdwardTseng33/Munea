package net.munea.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * 把資料交到使用者手上（2026-12-22 送測前走流程抓到）。
 *
 * 安卓的 App 內建網頁元件沒有「分享」功能，也沒有人接網頁的「下載」：
 * 以前按「下載一份」畫面說「資料已經整理好了」，其實什麼檔案都沒出來。
 *
 * · save：請系統開「存到哪裡」的畫面，由使用者自己選位置，App 直接寫進他選的那個檔。
 *   不經過暫存檔，所以手機裡不會多留一份（資安檢測 4.1.2.3.5），也不用要任何儲存權限。
 * · shareText：開系統分享面板，由使用者自己選要傳給哪個 App（4.1.2.5.1／4.1.2.5.3）。
 *   就診摘要以前是直接放進剪貼簿，別的 App 可能讀得到。
 */
@CapacitorPlugin(name = "MuneaSaveFile")
public class SaveFilePlugin extends Plugin {

    @PluginMethod
    public void save(PluginCall call) {
        String filename = call.getString("filename", "");
        String text = call.getString("text");
        if (filename == null || filename.trim().isEmpty() || text == null) {
            call.reject("filename and text are required", "invalid_arguments");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(call.getString("mimeType", "application/octet-stream"));
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        try {
            startActivityForResult(call, intent, "onLocationChosen");
        } catch (Exception e) {
            call.reject("no app can choose a location", "unavailable");
        }
    }

    @ActivityCallback
    private void onLocationChosen(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        Uri target = data == null ? null : data.getData();
        JSObject answer = new JSObject();
        if (result.getResultCode() != Activity.RESULT_OK || target == null) {
            answer.put("saved", false);
            call.resolve(answer);
            return;
        }
        byte[] bytes = call.getString("text", "").getBytes(StandardCharsets.UTF_8);
        // 使用者選的位置可能是雲端硬碟，寫入會等網路，不能卡住畫面
        getBridge().execute(() -> {
            try (OutputStream out = getContext().getContentResolver().openOutputStream(target, "wt")) {
                if (out == null) throw new IOException("no stream");
                out.write(bytes);
            } catch (Exception e) {
                call.reject("could not write the file", "write_failed");
                return;
            }
            answer.put("saved", true);
            call.resolve(answer);
        });
    }

    @PluginMethod
    public void shareText(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null || text.isEmpty()) {
            call.reject("text is required", "invalid_arguments");
            return;
        }
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("text/plain");
        send.putExtra(Intent.EXTRA_TEXT, text);
        try {
            getActivity().startActivity(Intent.createChooser(send, null));
            call.resolve();
        } catch (Exception e) {
            call.reject("no app can share text", "unavailable");
        }
    }
}
