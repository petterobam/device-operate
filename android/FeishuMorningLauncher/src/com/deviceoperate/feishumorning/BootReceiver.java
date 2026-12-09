package com.deviceoperate.feishumorning;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class BootReceiver extends BroadcastReceiver {
    static final String ACTION_ENABLE_WIRELESS_ADB =
            "com.deviceoperate.feishumorning.ENABLE_WIRELESS_ADB";

    @Override
    public void onReceive(Context context, Intent intent) {
        Scheduler.scheduleNext(context);
        WirelessAdb.ensureEnabled(context);
        WirelessAdb.scheduleRetries(context);
        ConnectionKeeper.start(context);
    }
}
