package com.deviceoperate.feishumorning;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.provider.Settings;
import android.util.Log;

/**
 * Re-enables Android's wireless debugging toggle after a reboot.
 *
 * The ROM clears Settings.Global.adb_wifi_enabled on boot, so adbd stops
 * listening on Wi-Fi until someone flips the switch again. Writing the setting
 * is enough to make AdbDebuggingManager restart adbd; it needs
 * WRITE_SECURE_SETTINGS, which we grant once over adb.
 */
final class WirelessAdb {
    private static final String TAG = "FeishuMorningLauncher";
    private static final String KEY_ENABLED = "adb_wifi_enabled";

    static final String ACTION_RETRY = "com.deviceoperate.feishumorning.WIRELESS_ADB_RETRY";

    private WirelessAdb() {
    }

    static void ensureEnabled(Context context) {
        try {
            int current = Settings.Global.getInt(context.getContentResolver(), KEY_ENABLED, 0);
            if (current == 0) {
                Settings.Global.putInt(context.getContentResolver(), KEY_ENABLED, 1);
                Log.i(TAG, "wireless adb: enabled");
            } else {
                // Value survived the reboot but adbd is not listening yet; force a
                // real 0 -> 1 transition so the settings observer fires again.
                Settings.Global.putInt(context.getContentResolver(), KEY_ENABLED, 0);
                Settings.Global.putInt(context.getContentResolver(), KEY_ENABLED, 1);
                Log.i(TAG, "wireless adb: re-toggled");
            }
        } catch (SecurityException e) {
            Log.w(TAG, "wireless adb: WRITE_SECURE_SETTINGS not granted", e);
        }
    }

    /** Wi-Fi may not be up yet when BOOT_COMPLETED arrives, so retry a couple of times. */
    static void scheduleRetries(Context context) {
        schedule(context, 20_000L, 1);
        schedule(context, 75_000L, 2);
    }

    private static void schedule(Context context, long delayMs, int requestCode) {
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarmManager == null) {
            return;
        }
        Intent intent = new Intent(context, AlarmReceiver.class);
        intent.setAction(ACTION_RETRY);
        PendingIntent operation = PendingIntent.getBroadcast(
                context,
                940 + requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | Scheduler.immutableFlag()
        );
        alarmManager.set(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + delayMs, operation);
    }
}
