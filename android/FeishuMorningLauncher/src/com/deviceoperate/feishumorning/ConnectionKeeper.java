package com.deviceoperate.feishumorning;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.wifi.WifiManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

/**
 * Keeps CPU and Wi-Fi awake while the phone is charging, so adbd stays
 * reachable over the LAN instead of being dropped by deep doze.
 *
 * Only holds the locks while charging: no battery cost when unplugged.
 */
public class ConnectionKeeper extends Service {
    private static final String TAG = "FeishuMorningLauncher";
    private static final String CHANNEL_ID = "feishu_keepalive";
    private static final int NOTIFICATION_ID = 901;
    private static final long RECHECK_MS = 60_000L;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean holding = false;

    private final Runnable recheck = new Runnable() {
        @Override
        public void run() {
            syncLockState();
            handler.postDelayed(this, RECHECK_MS);
        }
    };

    static void start(Context context) {
        try {
            Intent intent = new Intent(context, ConnectionKeeper.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Exception e) {
            Log.w(TAG, "keepalive: service start failed", e);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        startForeground(NOTIFICATION_ID, buildNotification("无线调试保活：等待充电"));

        PowerManager powerManager = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (powerManager != null) {
            wakeLock = powerManager.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "FeishuMorningLauncher:keepalive");
            wakeLock.setReferenceCounted(false);
        }

        WifiManager wifiManager =
                (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifiManager != null) {
            wifiLock = wifiManager.createWifiLock(
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF,
                    "FeishuMorningLauncher:wifi");
            wifiLock.setReferenceCounted(false);
        }

        handler.post(recheck);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        syncLockState();
        return START_STICKY;
    }

    private void syncLockState() {
        boolean charging = isCharging();
        if (charging == holding) {
            return;
        }
        holding = charging;

        if (charging) {
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire();
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                wifiLock.acquire();
            }
            updateNotification("无线调试保活中（充电）");
        } else {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
            if (wifiLock != null && wifiLock.isHeld()) {
                wifiLock.release();
            }
            updateNotification("无线调试保活：未充电，已暂停");
        }
        Log.i(TAG, "keepalive holding=" + holding);
    }

    private boolean isCharging() {
        BatteryManager batteryManager =
                (BatteryManager) getSystemService(Context.BATTERY_SERVICE);
        return batteryManager != null && batteryManager.isCharging();
    }

    private Notification buildNotification(String text) {
        NotificationManager manager =
                (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "无线调试保活",
                    NotificationManager.IMPORTANCE_MIN);
            channel.setShowBadge(false);
            manager.createNotificationChannel(channel);
        }

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        return builder
                .setSmallIcon(R.drawable.ic_stat_feishu)
                .setContentTitle("无线调试保活")
                .setContentText(text)
                .setOngoing(true)
                .setPriority(Notification.PRIORITY_MIN)
                .build();
    }

    private void updateNotification(String text) {
        NotificationManager manager =
                (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) {
            manager.notify(NOTIFICATION_ID, buildNotification(text));
        }
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
        if (wifiLock != null && wifiLock.isHeld()) {
            wifiLock.release();
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
