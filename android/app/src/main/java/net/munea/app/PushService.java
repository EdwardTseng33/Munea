package net.munea.app;

import android.app.NotificationManager;
import android.app.PendingIntent;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

/**
 * Google 把通知交到手機上的入口（2026-12-23）。
 *
 * App 沒開或在背景時，通知由系統直接跳出來，不會走到這裡；
 * App 正開著時系統不跳，交給這裡自己跳一則一樣的（iPhone 也是開著 App 照樣跳）。
 */
public class PushService extends FirebaseMessagingService {

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        RemoteMessage.Notification shown = message.getNotification();
        if (shown == null) return;
        String eventId = data.get("eventId");
        PendingIntent open = PendingIntent.getActivity(
            this, eventId == null ? 0 : eventId.hashCode(), PushPlugin.openIntent(this, message.getMessageId(), data::get),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        // 編號用 0＋同一個 tag：跟系統自己跳的那則是同一則，重送時蓋掉、不會變兩則
        getSystemService(NotificationManager.class).notify(shown.getTag(), 0,
            new NotificationCompat.Builder(this, PushPlugin.CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_munea_reminder)
                .setColor(ContextCompat.getColor(this, R.color.munea_teal))
                .setContentTitle(shown.getTitle())
                .setContentText(shown.getBody())
                .setStyle(new NotificationCompat.BigTextStyle().bigText(shown.getBody()))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(open)
                .build());
        PushPlugin.onReceived(PushPlugin.eventPayload(data::get));
    }

    @Override
    public void onNewToken(String token) {
        PushPlugin.onNewToken(token);
    }
}
