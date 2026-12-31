package com.lingyin.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * 聆音前台媒体播放服务：
 * 1. 保持 Android 退后台 / 锁屏期间音频持续播放不被系统冻结；
 * 2. 提供常驻媒体控制通知（上一曲 / 播放暂停 / 下一曲 / 关闭）；
 * 3. 监听拔耳机/蓝牙断开（ACTION_AUDIO_BECOMING_NOISY）自动暂停。
 * 注：音频焦点由同进程 Chromium WebView 内置 AudioFocusDelegate 统一持有，
 * 本服务不再重复 requestAudioFocus，避免顶掉 WebView <audio> 焦点导致自动暂停。
 */
public class MediaPlaybackService extends Service {
    public static final String ACTION_UPDATE = "com.lingyin.app.action.MEDIA_UPDATE";
    public static final String ACTION_STOP = "com.lingyin.app.action.MEDIA_STOP";
    public static final String ACTION_TOGGLE = "com.lingyin.app.action.MEDIA_TOGGLE";
    public static final String ACTION_PREV = "com.lingyin.app.action.MEDIA_PREV";
    public static final String ACTION_NEXT = "com.lingyin.app.action.MEDIA_NEXT";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_IS_PLAYING = "isPlaying";

    private static final String CHANNEL_ID = "lingyin_media_playback";
    private static final int NOTIFICATION_ID = 10421;

    private PowerManager.WakeLock wakeLock;
    private boolean noisyReceiverRegistered = false;

    private String currentTitle = "聆音";
    private String currentArtist = "";
    private boolean currentPlaying = false;

    private final BroadcastReceiver becomingNoisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction()) && currentPlaying) {
                LingyinNativePlugin.dispatchMediaAction("pause");
            }
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createChannelIfNeeded();
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Lingyin::MediaPlayback");
                wakeLock.setReferenceCounted(false);
            }
        } catch (Throwable ignored) {}
        try {
            IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(becomingNoisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(becomingNoisyReceiver, filter);
            }
            noisyReceiverRegistered = true;
        } catch (Throwable ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopServiceCleanly();
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            LingyinNativePlugin.dispatchMediaAction("pause");
            stopServiceCleanly();
            return START_NOT_STICKY;
        }
        if (ACTION_TOGGLE.equals(action)) {
            LingyinNativePlugin.dispatchMediaAction("toggle");
            return START_STICKY;
        }
        if (ACTION_PREV.equals(action)) {
            LingyinNativePlugin.dispatchMediaAction("prev");
            return START_STICKY;
        }
        if (ACTION_NEXT.equals(action)) {
            LingyinNativePlugin.dispatchMediaAction("next");
            return START_STICKY;
        }

        // ACTION_UPDATE
        String title = intent.getStringExtra(EXTRA_TITLE);
        String artist = intent.getStringExtra(EXTRA_ARTIST);
        boolean playing = intent.getBooleanExtra(EXTRA_IS_PLAYING, false);
        if (title != null && !title.isEmpty()) currentTitle = title;
        currentArtist = artist != null ? artist : "";
        currentPlaying = playing;

        if (currentPlaying) {
            acquireWakeLock();
        } else {
            releaseWakeLock();
        }

        Notification notification = buildNotification();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Throwable e) {
            // Android 13/14 无通知权限或受后台启动限制时安全降级，绝不导致崩溃
            android.util.Log.w("LingyinNative", "startForeground fallback: " + e);
        }
        return START_STICKY;
    }

    private void createChannelIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "音频播放控制",
                    NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("保持聆音后台播放并在通知栏显示播放控制");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
    }

    private PendingIntent serviceActionIntent(String action, int reqCode) {
        Intent i = new Intent(this, MediaPlaybackService.class);
        i.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, reqCode, i, flags);
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(currentTitle)
                .setContentText(currentArtist.isEmpty() ? (currentPlaying ? "正在播放" : "已暂停") : currentArtist)
                .setContentIntent(contentIntent)
                .setOngoing(currentPlaying)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .addAction(android.R.drawable.ic_media_previous, "上一曲", serviceActionIntent(ACTION_PREV, 1))
                .addAction(
                        currentPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                        currentPlaying ? "暂停" : "播放",
                        serviceActionIntent(ACTION_TOGGLE, 2)
                )
                .addAction(android.R.drawable.ic_media_next, "下一曲", serviceActionIntent(ACTION_NEXT, 3))
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "关闭", serviceActionIntent(ACTION_STOP, 4));

        return builder.build();
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) {
                // 最长 4 小时超时兜底，防止意外泄漏永不释放
                wakeLock.acquire(4L * 60L * 60L * 1000L);
            }
        } catch (Throwable ignored) {}
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {}
    }

    private void stopServiceCleanly() {
        currentPlaying = false;
        releaseWakeLock();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Throwable ignored) {}
        stopSelf();
    }

    @Override
    public void onDestroy() {
        releaseWakeLock();
        if (noisyReceiverRegistered) {
            try { unregisterReceiver(becomingNoisyReceiver); } catch (Throwable ignored) {}
            noisyReceiverRegistered = false;
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
