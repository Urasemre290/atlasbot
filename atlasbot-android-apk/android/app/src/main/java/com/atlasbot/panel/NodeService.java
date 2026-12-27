package com.atlasbot.panel;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.system.Os;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Keeps the Atlas Bot server (Node.js) running in the background. It is a foreground service
 * so Android does not stop the WhatsApp connection when the panel is closed.
 */
public class NodeService extends Service {

    private static final String TAG = "AtlasBot";
    private static final String CHANNEL_ID = "atlas_bot";
    private static final int NOTIFICATION_ID = 1;
    private static final AtomicBoolean STARTED = new AtomicBoolean(false);

    static void start(Context context) {
        Intent intent = new Intent(context, NodeService.class);
        context.startForegroundService(intent);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createChannel();
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }

        if (STARTED.compareAndSet(false, true)) {
            new Thread(this::runNode, "atlas-node").start();
        }
        return START_STICKY;
    }

    private void runNode() {
        try {
            File home = new File(getFilesDir(), "atlas");
            installAssets(home);

            Os.setenv("HOME", home.getAbsolutePath(), true);
            Os.setenv("TMPDIR", getCacheDir().getAbsolutePath(), true);
            Os.setenv("NODE_ENV", "production", true);

            String[] args = {
                "node",
                "--experimental-global-webcrypto",
                new File(home, "bootstrap.mjs").getAbsolutePath()
            };
            Log.i(TAG, "Starting Node.js server");
            int exitCode = NodeBridge.nativeStart(args);
            Log.w(TAG, "Node.js exited with code " + exitCode);
        } catch (Throwable t) {
            Log.e(TAG, "Could not start the server", t);
        }
    }

    private void createChannel() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID, "Atlas Bot", NotificationManager.IMPORTANCE_LOW);
        manager.createNotificationChannel(channel);
    }

    private Notification buildNotification() {
        return new Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("Atlas Bot")
            .setContentText("Sunucu çalışıyor")
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setOngoing(true)
            .build();
    }

    /**
     * Copies the bundled server files from the APK into the app's files folder.
     * Only the app files are replaced; data/ and .wa_auth/ (chats, settings, WhatsApp session) are kept.
     */
    private void installAssets(File home) throws IOException {
        AssetManager assets = getAssets();
        String version = readAssetText(assets, "atlas/VERSION").trim();
        File marker = new File(home, "INSTALLED_VERSION");
        if (marker.isFile() && version.equals(readFileText(marker).trim())) {
            return;
        }
        copyAssetDir(assets, "atlas", home);
        writeFileText(marker, version);
        Log.i(TAG, "Server files installed (" + version + ")");
    }

    private static void copyAssetDir(AssetManager assets, String assetPath, File dest) throws IOException {
        String[] children = assets.list(assetPath);
        if (children == null || children.length == 0) {
            copyAssetFile(assets, assetPath, dest);
            return;
        }
        if (!dest.isDirectory() && !dest.mkdirs()) {
            throw new IOException("Cannot create " + dest);
        }
        for (String child : children) {
            copyAssetDir(assets, assetPath + "/" + child, new File(dest, child));
        }
    }

    private static void copyAssetFile(AssetManager assets, String assetPath, File dest) throws IOException {
        File parent = dest.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IOException("Cannot create " + parent);
        }
        try (InputStream in = assets.open(assetPath);
             OutputStream out = new FileOutputStream(dest)) {
            byte[] buffer = new byte[65536];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
        }
    }

    private static String readAssetText(AssetManager assets, String path) throws IOException {
        try (InputStream in = assets.open(path)) {
            return new String(readAll(in), StandardCharsets.UTF_8);
        }
    }

    private static String readFileText(File file) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            return new String(readAll(in), StandardCharsets.UTF_8);
        }
    }

    // InputStream.readAllBytes() needs API 33, so read the stream by hand (minSdk is 29).
    private static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = in.read(buffer)) != -1) {
            bytes.write(buffer, 0, read);
        }
        return bytes.toByteArray();
    }

    private static void writeFileText(File file, String text) throws IOException {
        try (OutputStream out = new FileOutputStream(file)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
    }
}
