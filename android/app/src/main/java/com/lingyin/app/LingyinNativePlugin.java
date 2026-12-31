package com.lingyin.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.OpenableColumns;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLConnection;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.lang.ref.WeakReference;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;

/**
 * 聆音手机版原生能力：
 * 1. 本地回环 HTTP 媒体服务器（支持 Range 播放本地音频 / 代理在线音频并注入 Referer）
 * 2. 文件系统读取（音频目录扫描、字幕/台本/图片读取、时长解析）
 * 3. 原生目录浏览器、SAF 文件选择、文本导出、流式下载器
 */
@CapacitorPlugin(
        name = "LingyinNative",
        permissions = {
                @Permission(strings = {Manifest.permission.READ_EXTERNAL_STORAGE}, alias = "storageRead"),
                @Permission(strings = {Manifest.permission.WRITE_EXTERNAL_STORAGE}, alias = "storageWrite")
        }
)
public class LingyinNativePlugin extends Plugin {
    private static final String UA = "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    private static final int NATIVE_LOG_MAX = 600;
    private static final ArrayDeque<String> nativeLogs = new ArrayDeque<>();

    // 运行时日志环形缓冲：供「导出诊断日志」读取，和 logcat 同时输出
    private static void nativeLog(String level, String msg) {
        String line;
        synchronized (nativeLogs) {
            try {
                String t = new java.text.SimpleDateFormat("HH:mm:ss.SSS", Locale.US).format(new java.util.Date());
                line = t + " [" + level + "] " + msg;
            } catch (Throwable e) {
                line = "[" + level + "] " + msg;
            }
            nativeLogs.addLast(line);
            while (nativeLogs.size() > NATIVE_LOG_MAX) nativeLogs.removeFirst();
        }
        try {
            if ("E".equals(level)) android.util.Log.e("LingyinNative", msg);
            else if ("W".equals(level)) android.util.Log.w("LingyinNative", msg);
            else android.util.Log.i("LingyinNative", msg);
        } catch (Throwable ignored) {}
    }

    @PluginMethod
    public void getLogs(PluginCall call) {
        try {
            JSArray arr = new JSArray();
            synchronized (nativeLogs) {
                for (String line : nativeLogs) arr.put(line);
            }
            JSObject res = new JSObject();
            res.put("lines", arr);
            res.put("count", arr.length());
            call.resolve(res);
        } catch (Throwable t) {
            call.reject("getLogs failed: " + t);
        }
    }

    private volatile int serverPort = 0;
    private volatile String serverToken = "";
    private volatile boolean serverRunning = false;
    private ServerSocket serverSocket;
    private Thread serverAcceptThread;
    // 有界线程池：避免高并发代理/图片请求触发无界线程创建 OOM
    private final ExecutorService pool = new ThreadPoolExecutor(
            4, 32, 60L, TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(256),
            new ThreadPoolExecutor.CallerRunsPolicy()
    );
    private final Map<String, DownloadHolder> downloads = new ConcurrentHashMap<>();
    private static volatile WeakReference<LingyinNativePlugin> activePluginRef;

    public static void dispatchMediaAction(String action) {
        if (action == null || action.isEmpty()) return;
        WeakReference<LingyinNativePlugin> ref = activePluginRef;
        LingyinNativePlugin plugin = ref != null ? ref.get() : null;
        if (plugin != null) {
            try {
                JSObject payload = new JSObject();
                payload.put("action", action);
                plugin.notifyListeners("mediaAction", payload);
            } catch (Throwable ignored) {}
        }
    }

    private static class DownloadHolder {
        volatile HttpURLConnection conn;
        volatile Socket directSocket;
        final AtomicBoolean cancelled = new AtomicBoolean(false);
    }

    // ======================= 生命周期 =======================

    @Override
    public void load() {
        System.setProperty("http.keepAlive", "true");
        System.setProperty("http.maxConnections", "12");
        serverToken = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        activePluginRef = new WeakReference<>(this);
        nativeLog("I", "===== LingyinNative plugin load() =====");
        serverAcceptThread = new Thread(this::runServer, "LingyinMediaServer");
        serverAcceptThread.setDaemon(true);
        serverAcceptThread.start();
    }

    @Override
    protected void handleOnDestroy() {
        serverRunning = false;
        activePluginRef = null;
        try {
            Intent stopIntent = new Intent(getContext(), MediaPlaybackService.class);
            getContext().stopService(stopIntent);
        } catch (Throwable ignored) {}
        try { if (serverSocket != null) serverSocket.close(); } catch (Exception ignored) {}
        for (DownloadHolder h : downloads.values()) {
            h.cancelled.set(true);
            try { if (h.conn != null) h.conn.disconnect(); } catch (Exception ignored) {}
            try { if (h.directSocket != null) h.directSocket.close(); } catch (Exception ignored) {}
        }
        pool.shutdownNow();
    }

    @PluginMethod
    public void updateMediaPlayback(PluginCall call) {
        boolean active = call.getBoolean("active", false);
        boolean isPlaying = call.getBoolean("isPlaying", false);
        String title = call.getString("title", "聆音");
        String artist = call.getString("artist", "");
        try {
            android.content.Context ctx = getContext();
            if (!active) {
                Intent stopIntent = new Intent(ctx, MediaPlaybackService.class);
                ctx.stopService(stopIntent);
                resolveBool(call, true);
                return;
            }
            Intent intent = new Intent(ctx, MediaPlaybackService.class);
            intent.setAction(MediaPlaybackService.ACTION_UPDATE);
            intent.putExtra(MediaPlaybackService.EXTRA_TITLE, title);
            intent.putExtra(MediaPlaybackService.EXTRA_ARTIST, artist);
            intent.putExtra(MediaPlaybackService.EXTRA_IS_PLAYING, isPlaying);
            if (isPlaying) {
                ContextCompat.startForegroundService(ctx, intent);
            } else {
                // 暂停状态时仅在通知已存在或前台状态下更新，不触发 Android 12+ 后台 startForeground 限制
                ctx.startService(intent);
            }
            resolveBool(call, true);
        } catch (Throwable t) {
            nativeLog("W", "updateMediaPlayback skipped: " + t);
            resolveBool(call, false);
        }
    }

    private void resolveBool(PluginCall call, boolean value) {
        JSObject obj = new JSObject();
        obj.put("value", value);
        call.resolve(obj);
    }

    // ======================= 基础信息 =======================

    private boolean hasAllFilesAccess() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager();
        }
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    private String storageRoot() {
        return Environment.getExternalStorageDirectory().getAbsolutePath();
    }

    private File defaultDownloadDir() {
        File shared = new File(storageRoot(), "Download");
        if (hasAllFilesAccess()) {
            File dir = new File(shared, "Lingyin");
            if (dir.exists() || dir.mkdirs() || dir.exists()) return dir;
        }
        File dir = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "Lingyin");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        JSObject res = new JSObject();
        res.put("port", serverPort);
        res.put("token", serverToken);
        res.put("sdkInt", Build.VERSION.SDK_INT);
        res.put("allFilesGranted", hasAllFilesAccess());
        res.put("storageRoot", storageRoot());
        res.put("downloadDir", defaultDownloadDir().getAbsolutePath());
        try {
            res.put("versionName", getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName);
        } catch (Exception e) {
            res.put("versionName", "1.0.0");
        }
        call.resolve(res);
    }

    @PluginMethod
    public void getAccessStatus(PluginCall call) {
        JSObject res = new JSObject();
        res.put("allFilesGranted", hasAllFilesAccess());
        res.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(res);
    }

    @PluginMethod
    public void requestAllFilesAccess(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (hasAllFilesAccess()) {
                resolveBool(call, true);
                return;
            }
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                getActivity().startActivity(intent);
            } catch (Exception e) {
                try {
                    Intent intent = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                    getActivity().startActivity(intent);
                } catch (Exception ignored) {}
            }
            resolveBool(call, true);
        } else {
            requestPermissionForAlias("storageRead", call, "storagePermissionCallback");
        }
    }

    @PermissionCallback
    private void storagePermissionCallback(PluginCall call) {
        resolveBool(call, hasAllFilesAccess());
    }

    // ======================= 文件系统 =======================

    @PluginMethod
    public void listDir(PluginCall call) {
        String path = call.getString("path");
        if (path == null || path.isEmpty()) {
            call.reject("empty path", "INVALID_PATH");
            return;
        }
        File dir = new File(path);
        File[] files = dir.listFiles();
        if (files == null) {
            call.reject("no access: " + path, "NO_ACCESS");
            return;
        }
        List<File> list = new ArrayList<>(Arrays.asList(files));
        Collections.sort(list, (a, b) -> a.getName().compareToIgnoreCase(b.getName()));
        JSArray arr = new JSArray();
        for (File f : list) {
            try {
                JSObject o = new JSObject();
                o.put("name", f.getName());
                o.put("path", f.getAbsolutePath());
                o.put("isDirectory", f.isDirectory());
                o.put("size", f.length());
                o.put("mtime", f.lastModified());
                arr.put(o);
            } catch (Exception ignored) {}
        }
        JSObject res = new JSObject();
        res.put("files", arr);
        call.resolve(res);
    }

    private static final Set<String> AUDIO_EXTS = new HashSet<>(Arrays.asList(
            ".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac", ".wma", ".opus"
    ));
    private static final Set<String> SUBTITLE_EXTS = new HashSet<>(Arrays.asList(
            ".lrc", ".srt", ".vtt", ".ass", ".ssa"
    ));
    private static final Set<String> IMAGE_EXTS = new HashSet<>(Arrays.asList(
            ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".jfif", ".svg"
    ));
    private static final Set<String> SCRIPT_EXTS = new HashSet<>(Arrays.asList(
            ".txt", ".md", ".text"
    ));
    private static final String[] IGNORED_SCRIPT_KEYWORDS = new String[]{
            "debug", "log", "error", "changelog", "update", "license", "install",
            "readme_player", "dlsite_order", "url", "link"
    };

    private static String extOf(String name) {
        if (name == null) return "";
        int idx = name.lastIndexOf('.');
        return idx < 0 ? "" : name.substring(idx).toLowerCase(Locale.ROOT);
    }

    private static boolean isIgnoredScriptName(String lowerName) {
        for (String kw : IGNORED_SCRIPT_KEYWORDS) {
            if (lowerName.contains(kw)) return true;
        }
        return false;
    }

    private static JSObject makeScanEntry(File f, String relPath) {
        JSObject o = new JSObject();
        o.put("name", f.getName());
        o.put("path", f.getAbsolutePath());
        o.put("relativePath", relPath);
        o.put("size", f.length());
        o.put("mtime", f.lastModified());
        return o;
    }

    private void scanWorkDirRecursive(
            File dir,
            String basePrefix,
            int depth,
            Set<String> visitedDirs,
            JSArray audioArr,
            JSArray subtitleArr,
            JSArray scriptArr,
            JSArray imageArr
    ) {
        if (depth > 16 || dir == null || !dir.isDirectory()) return;
        try {
            String canon = dir.getCanonicalPath();
            if (!visitedDirs.add(canon)) return;
        } catch (IOException ignored) {}
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File f : children) {
            String name = f.getName();
            if (name == null || name.isEmpty() || name.startsWith(".")) continue;
            if (f.isDirectory()) {
                scanWorkDirRecursive(f, basePrefix, depth + 1, visitedDirs, audioArr, subtitleArr, scriptArr, imageArr);
            } else if (f.isFile()) {
                String abs = f.getAbsolutePath();
                String rel = abs.startsWith(basePrefix) ? abs.substring(basePrefix.length()) : name;
                String ext = extOf(name);
                if (AUDIO_EXTS.contains(ext)) {
                    audioArr.put(makeScanEntry(f, rel));
                } else if (SUBTITLE_EXTS.contains(ext)) {
                    subtitleArr.put(makeScanEntry(f, rel));
                } else if (IMAGE_EXTS.contains(ext)) {
                    imageArr.put(makeScanEntry(f, rel));
                } else if (SCRIPT_EXTS.contains(ext) && !isIgnoredScriptName(name.toLowerCase(Locale.ROOT))) {
                    scriptArr.put(makeScanEntry(f, rel));
                }
            }
        }
    }

    /**
     * 单次原生递归扫描作品目录：一次跨桥调用同时返回音频、字幕、台本与画集图片清单，
     * 替代前端 3 次独立递归 listDir 跨桥遍历。
     */
    @PluginMethod
    public void scanWorkDir(PluginCall call) {
        final String path = call.getString("path");
        if (path == null || path.isEmpty()) {
            call.reject("empty path", "INVALID_PATH");
            return;
        }
        pool.execute(() -> {
            try {
                File root = new File(path);
                if (!root.exists() || !root.isDirectory()) {
                    call.reject("not a directory: " + path, "NO_ACCESS");
                    return;
                }
                String base = root.getAbsolutePath();
                if (!base.endsWith(File.separator)) base = base + File.separator;
                JSArray audioArr = new JSArray();
                JSArray subtitleArr = new JSArray();
                JSArray scriptArr = new JSArray();
                JSArray imageArr = new JSArray();
                scanWorkDirRecursive(root, base, 0, new HashSet<>(), audioArr, subtitleArr, scriptArr, imageArr);
                JSObject res = new JSObject();
                res.put("audioFiles", audioArr);
                res.put("subtitleFiles", subtitleArr);
                res.put("scriptFiles", scriptArr);
                res.put("imageFiles", imageArr);
                call.resolve(res);
            } catch (Throwable t) {
                call.reject("scanWorkDir failed: " + t, "SCAN_FAILED");
            }
        });
    }

    @PluginMethod
    public void stat(PluginCall call) {
        String path = call.getString("path");
        if (path == null) { call.resolve(); return; }
        File f = new File(path);
        if (!f.exists()) { call.resolve(); return; }
        JSObject res = new JSObject();
        res.put("size", f.length());
        res.put("mtime", f.lastModified());
        res.put("isDirectory", f.isDirectory());
        call.resolve(res);
    }

    @PluginMethod
    public void exists(PluginCall call) {
        String path = call.getString("path");
        JSObject res = new JSObject();
        res.put("exists", path != null && new File(path).exists());
        call.resolve(res);
    }

    @PluginMethod
    public void readText(PluginCall call) {
        String path = call.getString("path");
        String encoding = call.getString("encoding", "utf-8");
        if (path == null) { call.reject("empty path"); return; }
        try {
            File f = new File(path);
            if (!f.exists() || f.isDirectory()) { call.reject("not found", "NOT_FOUND"); return; }
            if (f.length() > 40L * 1024 * 1024) { call.reject("file too large", "TOO_LARGE"); return; }
            byte[] bytes = new byte[(int) f.length()];
            try (FileInputStream fis = new FileInputStream(f)) {
                int off = 0;
                while (off < bytes.length) {
                    int n = fis.read(bytes, off, bytes.length - off);
                    if (n < 0) break;
                    off += n;
                }
                if (off < bytes.length) bytes = Arrays.copyOf(bytes, off);
            }
            String content;
            if ("utf-8".equalsIgnoreCase(encoding)) {
                content = new String(bytes, StandardCharsets.UTF_8);
                if (content.length() > 0 && content.charAt(0) == '\uFEFF') content = content.substring(1);
            } else {
                content = new String(bytes, encoding);
            }
            JSObject res = new JSObject();
            res.put("content", content);
            call.resolve(res);
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "read failed" : e.getMessage(), "READ_FAILED", e);
        }
    }

    @PluginMethod
    public void getDuration(PluginCall call) {
        String path = call.getString("path");
        double seconds = 0;
        if (path != null) {
            MediaMetadataRetriever mmr = new MediaMetadataRetriever();
            try {
                mmr.setDataSource(path);
                String d = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
                if (d != null) seconds = Long.parseLong(d) / 1000.0;
            } catch (Exception ignored) {
            } finally {
                try { mmr.release(); } catch (Exception ignored) {}
            }
        }
        JSObject res = new JSObject();
        res.put("duration", seconds);
        call.resolve(res);
    }

    // ======================= 目录选择器 =======================

    @PluginMethod
    public void pickDirectory(PluginCall call) {
        if (!hasAllFilesAccess()) {
            call.reject("no storage permission", "NO_ACCESS");
            return;
        }
        String startPath = call.getString("startPath", storageRoot());
        getActivity().runOnUiThread(() -> showDirectoryDialog(call, new File(startPath)));
    }

    private void showDirectoryDialog(PluginCall call, File dir) {
        try {
            if (dir == null || !dir.isDirectory()) dir = new File(storageRoot());
            final File current = dir;
            final String root = storageRoot();
            File[] subs = current.listFiles();
            List<File> dirs = new ArrayList<>();
            if (subs != null) {
                for (File f : subs) {
                    if (f.isDirectory() && !f.getName().startsWith(".")) dirs.add(f);
                }
            }
            Collections.sort(dirs, new Comparator<File>() {
                @Override public int compare(File a, File b) { return a.getName().compareToIgnoreCase(b.getName()); }
            });
            boolean canGoUp = current.getParentFile() != null && current.getAbsolutePath().startsWith(root) && !current.getAbsolutePath().equals(root);
            List<String> labels = new ArrayList<>();
            if (canGoUp) labels.add(getContext().getString(R.string.native_up));
            for (int i = 0; i < dirs.size() && i < 300; i++) labels.add("\uD83D\uDCC1 " + dirs.get(i).getName());
            if (labels.isEmpty()) labels.add(getContext().getString(R.string.native_empty));
            final String[] items = labels.toArray(new String[0]);
            AlertDialog.Builder b = new AlertDialog.Builder(getActivity());
            b.setTitle(current.getAbsolutePath());
            b.setItems(items, (d, which) -> {
                int offset = canGoUp ? 1 : 0;
                if (canGoUp && which == 0) {
                    showDirectoryDialog(call, current.getParentFile());
                } else if (which - offset < dirs.size()) {
                    showDirectoryDialog(call, dirs.get(which - offset));
                }
            });
            b.setPositiveButton(R.string.native_choose_folder, (d, w) -> {
                JSObject res = new JSObject();
                res.put("path", current.getAbsolutePath());
                call.resolve(res);
            });
            b.setNegativeButton(R.string.native_cancel, (d, w) -> call.resolve());
            b.setOnCancelListener(d -> call.resolve());
            b.show();
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "dialog failed" : e.getMessage());
        }
    }

    // ======================= SAF 文件选择 =======================

    @PluginMethod
    public void pickFiles(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        if (call.getBoolean("multiple", false)) {
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        startActivityForResult(call, intent, "pickFilesResult");
    }

    @ActivityCallback
    private void pickFilesResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        try {
            if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
                call.resolve();
                return;
            }
            Intent data = result.getData();
            List<Uri> uris = new ArrayList<>();
            if (data.getClipData() != null) {
                for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                    uris.add(data.getClipData().getItemAt(i).getUri());
                }
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
            File importDir = new File(getContext().getCacheDir(), "imports");
            if (!importDir.exists()) importDir.mkdirs();
            cleanupOldImportCache(importDir);
            ContentResolver resolver = getContext().getContentResolver();
            JSArray arr = new JSArray();
            int idx = 0;
            for (Uri uri : uris) {
                String name = "file_" + idx;
                try (Cursor cursor = resolver.query(uri, null, null, null, null)) {
                    if (cursor != null && cursor.moveToFirst()) {
                        int col = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        if (col >= 0) {
                            String dn = cursor.getString(col);
                            if (dn != null && !dn.isEmpty()) name = dn;
                        }
                    }
                } catch (Exception ignored) {}
                String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
                File out = new File(importDir, System.currentTimeMillis() + "_" + idx + "_" + safe);
                try (InputStream in = resolver.openInputStream(uri); FileOutputStream fos = new FileOutputStream(out)) {
                    if (in == null) continue;
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
                }
                JSObject o = new JSObject();
                o.put("name", name);
                o.put("path", out.getAbsolutePath());
                o.put("isDirectory", false);
                o.put("size", out.length());
                arr.put(o);
                idx++;
            }
            JSObject res = new JSObject();
            res.put("files", arr);
            call.resolve(res);
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "pick failed" : e.getMessage());
        }
    }

    // 清理过期 SAF 导入缓存（保留最近 20 个且 7 天内有效），防止 cacheDir/imports 无限膨胀
    private void cleanupOldImportCache(File importDir) {
        try {
            File[] existing = importDir.listFiles();
            if (existing == null || existing.length == 0) return;
            long cutoff = System.currentTimeMillis() - 7L * 24L * 60L * 60L * 1000L;
            Arrays.sort(existing, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
            for (int i = 0; i < existing.length; i++) {
                File f = existing[i];
                if (i >= 20 || f.lastModified() < cutoff) {
                    try { f.delete(); } catch (Exception ignored) {}
                }
            }
        } catch (Throwable ignored) {}
    }

    // ======================= 文本导出 =======================

    private String sanitizeFileName(String name) {
        if (name == null || name.trim().isEmpty()) name = "lingyin_" + System.currentTimeMillis() + ".txt";
        return name.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    @PluginMethod
    public void saveText(PluginCall call) {
        String fileName = sanitizeFileName(call.getString("fileName", "lingyin.txt"));
        String content = call.getString("content", "");
        String subDir = call.getString("subDir", "");
        try {
            File dir = defaultDownloadDir();
            if (subDir != null && !subDir.isEmpty()) dir = new File(dir, subDir.replaceAll("[\\\\/:*?\"<>|]", "_"));
            if (!dir.exists()) dir.mkdirs();
            File out = new File(dir, fileName);
            try (FileOutputStream fos = new FileOutputStream(out)) {
                fos.write((content == null ? "" : content).getBytes(StandardCharsets.UTF_8));
            }
            JSObject res = new JSObject();
            res.put("path", out.getAbsolutePath());
            res.put("name", out.getName());
            call.resolve(res);
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "save failed" : e.getMessage());
        }
    }

    // ======================= 流式下载 =======================

    private boolean isAsmrHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        return h.equals("asmr.one") || h.endsWith(".asmr.one") || h.endsWith(".kiko-play-niptan.one") || h.endsWith(".kikoplayninjas.one") || h.endsWith(".afdacdn.com") || h.endsWith(".afdacdn.net");
    }

    // 音频 CDN：走 VPN/代理时 TLS 握手常被节点阻断，需要绕过 VPN 从底层物理网络直连
    private boolean isMediaCdnHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        return h.endsWith("kiko-play-niptan.one") || h.endsWith("kikoplayninjas.one") || h.endsWith("afdacdn.com") || h.endsWith("afdacdn.net");
    }

    private List<Network> findDirectNetworks() {
        List<Network> ordered = new ArrayList<>();
        try {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(android.content.Context.CONNECTIVITY_SERVICE);
            if (cm == null) return ordered;
            Network[] nets = cm.getAllNetworks();
            // 先看当前 VPN 走的是哪种底层传输（WiFi / 蜂窝 / 以太网），优先选同一传输的物理网络
            boolean vpnWifi = false, vpnCell = false, vpnEth = false;
            for (Network n : nets) {
                NetworkCapabilities vc = cm.getNetworkCapabilities(n);
                if (vc != null && vc.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    vpnWifi = vc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
                    vpnCell = vc.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
                    vpnEth = vc.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET);
                    break;
                }
            }
            Map<Network, Integer> scores = new HashMap<>();
            for (Network n : nets) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                if (caps == null) continue;
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue;
                if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) continue;
                if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) continue;
                boolean wifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
                boolean cell = caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
                boolean eth = caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET);
                boolean usb = caps.hasTransport(NetworkCapabilities.TRANSPORT_USB);
                if (!(wifi || cell || eth || usb)) continue;
                if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_RESTRICTED)) continue;
                int score = 0;
                // 关键：Android 16 真机上任意选到的蜂窝 147 绑定会 EPERM；必须优先 VPN 实际使用的底层传输
                if ((wifi && vpnWifi) || (cell && vpnCell) || (eth && vpnEth)) score += 200;
                if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) score += 60;
                if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_SUSPENDED)) score += 20;
                if (wifi) score += 5;
                scores.put(n, score);
                ordered.add(n);
            }
            ordered.sort((a, b) -> Integer.compare(scores.get(b), scores.get(a)));
            return ordered;
        } catch (Throwable ignored) {
            return ordered;
        }
    }

    private Network findDirectNetwork() {
        List<Network> list = findDirectNetworks();
        return list.isEmpty() ? null : list.get(0);
    }

    @SuppressWarnings("deprecation")
    private HttpURLConnection openRaw(String urlStr, boolean preferDirectForCdn) throws IOException {
        URL url = new URL(urlStr);
        HttpURLConnection conn = null;
        if (preferDirectForCdn && isMediaCdnHost(url.getHost())) {
            try {
                Network direct = findDirectNetwork();
                if (direct != null) {
                    URLConnection uc = direct.openConnection(url);
                    if (uc instanceof HttpURLConnection) {
                        conn = (HttpURLConnection) uc;
                        nativeLog("I", "CDN direct network=" + direct + " host=" + url.getHost());
                    }
                } else {
                    nativeLog("W", "CDN direct network unavailable, fallback host=" + url.getHost());
                }
            } catch (Throwable t) {
                nativeLog("W", "CDN direct open failed host=" + url.getHost() + " err=" + t);
                conn = null;
            }
        }
        if (conn == null) conn = (HttpURLConnection) url.openConnection();
        return conn;
    }

    @PluginMethod
    public void networkDiag(PluginCall call) {
        try {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(android.content.Context.CONNECTIVITY_SERVICE);
            JSArray arr = new JSArray();
            if (cm != null) {
                for (Network n : cm.getAllNetworks()) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                    if (caps == null) continue;
                    JSObject o = new JSObject();
                    o.put("net", n.toString());
                    o.put("wifi", caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI));
                    o.put("cellular", caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR));
                    o.put("ethernet", caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET));
                    o.put("usb", caps.hasTransport(NetworkCapabilities.TRANSPORT_USB));
                    o.put("vpn", caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN));
                    o.put("internet", caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET));
                    o.put("notVpn", caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN));
                    o.put("notRestricted", caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_RESTRICTED));
                    o.put("validated", caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED));
                    o.put("notSuspended", caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_SUSPENDED));
                    arr.put(o);
                }
            }
            Network direct = findDirectNetwork();
            JSArray candArr = new JSArray();
            for (Network dn : findDirectNetworks()) candArr.put(dn.toString());
            JSObject res = new JSObject();
            res.put("networks", arr);
            res.put("direct", direct != null ? direct.toString() : null);
            res.put("directCandidates", candArr);
            call.resolve(res);
        } catch (Throwable t) {
            call.reject("diag failed: " + t);
        }
    }

    private HttpURLConnection openConnection(String urlStr, String cookie, String refererOverride) throws IOException {
        String current = urlStr;
        for (int i = 0; i < 6; i++) {
            URL url = new URL(current);
            HttpURLConnection conn = openRaw(current, true);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("Accept-Encoding", "identity");
            String host = url.getHost();
            if (isAsmrHost(host)) {
                conn.setRequestProperty("Referer", "https://asmr.one/");
                conn.setRequestProperty("Origin", "https://asmr.one");
            } else if (refererOverride != null && !refererOverride.isEmpty()) {
                conn.setRequestProperty("Referer", refererOverride);
            }
            if (cookie != null && !cookie.isEmpty()) conn.setRequestProperty("Cookie", cookie);
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null) throw new IOException("redirect without location");
                current = new URL(url, loc).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("too many redirects");
    }

    @PluginMethod
    public void downloadFile(PluginCall call) {
        final String id = call.getString("id", "d_" + System.currentTimeMillis());
        final String url = call.getString("url");
        final String dirPath = call.getString("dirPath");
        final String fileName = sanitizeFileName(call.getString("fileName", "download.bin"));
        final String cookie = call.getString("cookie", "");
        if (url == null || dirPath == null) {
            call.reject("missing url or dirPath", "INVALID_ARGS");
            return;
        }
        final DownloadHolder holder = new DownloadHolder();
        downloads.put(id, holder);
        pool.execute(() -> {
            File part = null;
            File out = null;
            DirectResponse directResp = null;
            try {
                File dir = new File(dirPath);
                if (!dir.exists() && !dir.mkdirs() && !dir.exists()) throw new IOException("cannot create dir: " + dirPath);
                out = new File(dir, fileName);
                part = new File(dir, fileName + ".part");
                InputStream rawIn;
                long total;
            if (isMediaCdnHost(new URL(url).getHost())) {
                    // 若无 VPN 或系统禁止显式绑网卡（如 Android 16 EPERM），优先走默认网络长连接池
                    HttpURLConnection pooledConn = null;
                    if (shouldUsePooledDefaultForCdn() || probeDirectBindBlocked()) {
                        try {
                            pooledConn = openPooledCdnConnection(url, "bytes=0-", cookie, null, "GET", true);
                            int code = pooledConn.getResponseCode();
                            if (code >= 400) {
                                drainQuietly(pooledConn.getErrorStream());
                                pooledConn.disconnect();
                                pooledConn = null;
                            }
                        } catch (Exception pe) {
                            nativeLog("W", "download pooled CDN failed, fallback raw direct err=" + pe);
                            if (pooledConn != null) { try { pooledConn.disconnect(); } catch (Exception ignored) {} pooledConn = null; }
                        }
                    }
                    if (pooledConn != null) {
                        holder.conn = pooledConn;
                        total = pooledConn.getContentLengthLong();
                        rawIn = pooledConn.getInputStream();
                    } else {
                        // CDN 音频下载同样绕过系统全局代理/VPN，走底层网络直连。
                        // Range: bytes=0- 让上游返回 Content-Length 固定的 206 实体，避免 chunked 编码。
                        directResp = openDirectHttps(url, "bytes=0-", cookie, null, "GET");
                        if (directResp.status >= 400) throw new IOException("HTTP " + directResp.status);
                        holder.directSocket = directResp.socket;
                        String cls = directResp.headers.get("content-length");
                        long len = -1;
                        try { len = cls != null ? Long.parseLong(cls.trim()) : -1; } catch (Exception ignored) {}
                        total = len;
                        rawIn = directResp.body;
                    }
                } else {
                    HttpURLConnection conn = openConnection(url, cookie, null);
                    holder.conn = conn;
                    int code = conn.getResponseCode();
                    if (code >= 400) {
                        conn.disconnect();
                        throw new IOException("HTTP " + code);
                    }
                    total = conn.getContentLengthLong();
                    rawIn = conn.getInputStream();
                }
                long downloaded = 0;
                long lastNotify = 0;
                long lastTime = System.currentTimeMillis();
                long lastBytes = 0;
                byte[] buf = new byte[64 * 1024];
                try (InputStream in = new BufferedInputStream(rawIn); FileOutputStream fos = new FileOutputStream(part)) {
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        if (holder.cancelled.get()) throw new IOException("cancelled");
                        fos.write(buf, 0, n);
                        downloaded += n;
                        long now = System.currentTimeMillis();
                        if (now - lastNotify >= 300 || (total > 0 && downloaded >= total)) {
                            long elapsed = now - lastTime;
                            long speed = elapsed > 0 ? (downloaded - lastBytes) * 1000 / elapsed : 0;
                            JSObject p = new JSObject();
                            p.put("id", id);
                            p.put("downloaded", downloaded);
                            p.put("total", total);
                            p.put("progress", total > 0 ? Math.min(100, (int) (downloaded * 100 / total)) : 0);
                            p.put("speed", speed);
                            p.put("fileName", fileName);
                            notifyListeners("downloadProgress", p);
                            lastNotify = now;
                            lastTime = now;
                            lastBytes = downloaded;
                        }
                    }
                }
                if (directResp != null) { directResp.close(); directResp = null; }
                if (holder.conn != null) holder.conn.disconnect();
                if (holder.cancelled.get()) throw new IOException("cancelled");
                if (part.exists() && !part.renameTo(out)) {
                    try (FileInputStream fis = new FileInputStream(part); FileOutputStream fos = new FileOutputStream(out)) {
                        byte[] b = new byte[64 * 1024]; int n;
                        while ((n = fis.read(b)) > 0) fos.write(b, 0, n);
                    }
                    part.delete();
                }
                JSObject res = new JSObject();
                res.put("id", id);
                res.put("success", true);
                res.put("path", out.getAbsolutePath());
                res.put("size", downloaded);
                nativeLog("I", "download success id=" + id + " size=" + downloaded + " path=" + out.getAbsolutePath());
                call.resolve(res);
                JSObject p = new JSObject();
                p.put("id", id); p.put("downloaded", downloaded); p.put("total", total);
                p.put("progress", 100); p.put("speed", 0); p.put("fileName", fileName);
                notifyListeners("downloadProgress", p);
            } catch (Exception e) {
                if (part != null) { try { part.delete(); } catch (Exception ignored) {} }
                if (directResp != null) { try { directResp.close(); } catch (Exception ignored) {} }
                if (holder.conn != null) { try { holder.conn.disconnect(); } catch (Exception ignored) {} }
                boolean cancelled = holder.cancelled.get() || "cancelled".equals(e.getMessage());
                nativeLog(cancelled ? "I" : "W", "download " + (cancelled ? "cancelled" : "failed") + " id=" + id + " url=" + url + " err=" + e);
                if (cancelled) call.reject("已取消", "CANCELLED");
                else call.reject(e.getMessage() == null ? "download failed" : e.getMessage(), "DOWNLOAD_FAILED");
            } finally {
                downloads.remove(id);
            }
        });
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        String id = call.getString("id");
        DownloadHolder holder = id == null ? null : downloads.get(id);
        if (holder != null) {
            holder.cancelled.set(true);
            try { if (holder.conn != null) holder.conn.disconnect(); } catch (Exception ignored) {}
            try { if (holder.directSocket != null) holder.directSocket.close(); } catch (Exception ignored) {}
            resolveBool(call, true);
        } else {
            resolveBool(call, false);
        }
    }

    // ======================= 本地媒体 HTTP 服务器 =======================

    private void runServer() {
        int retries = 0;
        while (retries < 5) {
            try {
                serverSocket = new ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"));
                serverPort = serverSocket.getLocalPort();
                serverRunning = true;
                retries = 0;
                nativeLog("I", "Local media server started on 127.0.0.1:" + serverPort);
                while (serverRunning) {
                    final Socket socket = serverSocket.accept();
                    pool.execute(() -> handleClient(socket));
                }
                return;
            } catch (IOException e) {
                if (!serverRunning && serverPort > 0) return;
                retries++;
                nativeLog("W", "runServer IOException (attempt " + retries + "/5): " + e);
                try { if (serverSocket != null) serverSocket.close(); } catch (Exception ignored) {}
                serverSocket = null;
                try { Thread.sleep(500L * retries); } catch (InterruptedException ie) { return; }
            }
        }
        nativeLog("E", "Local media server exited after 5 consecutive failures");
    }

    private String resolveCorsOrigin(Map<String, String> headers) {
        String origin = headers != null ? headers.get("origin") : null;
        if (origin != null) {
            String lower = origin.toLowerCase(Locale.ROOT);
            if (lower.equals("http://localhost")
                    || lower.equals("https://localhost")
                    || lower.equals("capacitor://localhost")
                    || lower.startsWith("http://localhost:")
                    || lower.startsWith("http://127.0.0.1:")) {
                return origin;
            }
        }
        return "http://localhost";
    }

    // 禁止通过本地回环 /file 读取应用私有数据目录（保护数据库与 API Key），仅放行 SAF 导入缓存目录
    private boolean isBlockedPrivatePath(File file) {
        try {
            String canon = file.getCanonicalPath();
            String dataDir = new File(getContext().getApplicationInfo().dataDir).getCanonicalPath();
            String importsDir = new File(getContext().getCacheDir(), "imports").getCanonicalPath();
            if (canon.equals(importsDir) || canon.startsWith(importsDir + File.separator)) {
                return false;
            }
            if (canon.equals(dataDir) || canon.startsWith(dataDir + File.separator)) {
                return true;
            }
        } catch (Throwable ignored) {}
        return false;
    }

    // 禁止 /proxy 代理非 HTTP(S) 协议或内网/回环地址（SSRF 防护）
    private boolean isAllowedProxyUrl(String urlStr) {
        try {
            URL u = new URL(urlStr);
            String proto = u.getProtocol();
            if (!"http".equalsIgnoreCase(proto) && !"https".equalsIgnoreCase(proto)) return false;
            String host = u.getHost();
            if (host == null || host.isEmpty()) return false;
            String h = host.toLowerCase(Locale.ROOT);
            if (h.equals("localhost") || h.equals("::1") || h.equals("[::1]") || h.endsWith(".local")) return false;
            if (h.startsWith("127.") || h.startsWith("10.") || h.startsWith("169.254.") || h.startsWith("192.168.") || h.equals("0.0.0.0")) return false;
            if (h.startsWith("172.")) {
                String[] segs = h.split("\\.");
                if (segs.length >= 2) {
                    int second = Integer.parseInt(segs[1]);
                    if (second >= 16 && second <= 31) return false;
                }
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') bos.write(c);
            if (bos.size() > 16384) break;
        }
        if (c == -1 && bos.size() == 0) return null;
        return new String(bos.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    private static String mimeOf(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".flac")) return "audio/flac";
        if (lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
        if (lower.endsWith(".m4a")) return "audio/mp4";
        if (lower.endsWith(".aac")) return "audio/aac";
        if (lower.endsWith(".wma")) return "audio/x-ms-wma";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".txt") || lower.endsWith(".lrc") || lower.endsWith(".srt") || lower.endsWith(".vtt")) return "text/plain; charset=utf-8";
        return "application/octet-stream";
    }

    private static void sendSimple(OutputStream out, int code, String status, String body, String corsOrigin) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        String allowOrigin = (corsOrigin == null || corsOrigin.isEmpty()) ? "http://localhost" : corsOrigin;
        String head = "HTTP/1.1 " + code + " " + status + "\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: " + b.length + "\r\nAccess-Control-Allow-Origin: " + allowOrigin + "\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.ISO_8859_1));
        out.write(b);
        out.flush();
    }

    private static void sendSimple(OutputStream out, int code, String status, String body) throws IOException {
        sendSimple(out, code, status, body, "http://localhost");
    }

    private void handleClient(Socket socket) {
        try {
            socket.setSoTimeout(30000);
            InputStream in = new BufferedInputStream(socket.getInputStream());
            OutputStream out = new BufferedOutputStream(socket.getOutputStream());
            String reqLine = readLine(in);
            if (reqLine == null || reqLine.isEmpty()) { socket.close(); return; }
            String[] parts = reqLine.split(" ");
            if (parts.length < 2) { socket.close(); return; }
            String method = parts[0].toUpperCase(Locale.ROOT);
            String target = parts[1];
            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0) headers.put(line.substring(0, idx).trim().toLowerCase(Locale.ROOT), line.substring(idx + 1).trim());
            }
            String corsOrigin = resolveCorsOrigin(headers);

            int qIdx = target.indexOf('?');
            String path = qIdx >= 0 ? target.substring(0, qIdx) : target;
            Map<String, String> params = new HashMap<>();
            if (qIdx >= 0 && qIdx < target.length() - 1) {
                for (String pair : target.substring(qIdx + 1).split("&")) {
                    int eq = pair.indexOf('=');
                    if (eq > 0) {
                        try {
                            params.put(URLDecoder.decode(pair.substring(0, eq), "UTF-8"), URLDecoder.decode(pair.substring(eq + 1), "UTF-8"));
                        } catch (IllegalArgumentException badEnc) {
                            sendSimple(out, 400, "Bad Request", "malformed query encoding", corsOrigin);
                            socket.close();
                            return;
                        }
                    }
                }
            }

            if ("/ping".equals(path)) {
                sendSimple(out, 200, "OK", "lingyin-media-server", corsOrigin);
                socket.close();
                return;
            }

            String token = params.get("token");
            if (!serverToken.equals(token)) {
                sendSimple(out, 403, "Forbidden", "invalid token", corsOrigin);
                socket.close();
                return;
            }

            if ("/file".equals(path)) {
                String filePath = params.get("path");
                if (filePath == null) { sendSimple(out, 400, "Bad Request", "missing path", corsOrigin); socket.close(); return; }
                File targetFile = new File(filePath);
                if (isBlockedPrivatePath(targetFile)) {
                    nativeLog("W", "Blocked private path access: " + filePath);
                    sendSimple(out, 403, "Forbidden", "private path denied", corsOrigin);
                    socket.close();
                    return;
                }
                serveFile(method, targetFile, headers.get("range"), out, corsOrigin);
            } else if ("/proxy".equals(path)) {
                String url = params.get("url");
                if (url == null) { sendSimple(out, 400, "Bad Request", "missing url", corsOrigin); socket.close(); return; }
                if (!isAllowedProxyUrl(url)) {
                    nativeLog("W", "Blocked disallowed proxy url: " + url);
                    sendSimple(out, 403, "Forbidden", "disallowed target", corsOrigin);
                    socket.close();
                    return;
                }
                proxyUrl(method, url, headers, out, corsOrigin);
            } else {
                sendSimple(out, 404, "Not Found", "not found", corsOrigin);
            }
            out.flush();
            socket.close();
        } catch (Exception e) {
            String msg = String.valueOf(e);
            if (!(msg.contains("Socket closed") || msg.contains("Broken pipe") || msg.contains("Connection reset"))) {
                nativeLog("W", "handleClient error: " + e);
            }
            try { socket.close(); } catch (Exception ignored) {}
        }
    }

    private void serveFile(String method, File file, String range, OutputStream out, String corsOrigin) throws IOException {
        nativeLog("I", "serveFile method=" + method + " exists=" + file.exists() + " readable=" + file.canRead() + " size=" + file.length() + " range=" + range + " path=" + file.getAbsolutePath());
        if (!file.exists() || !file.isFile() || !file.canRead()) {
            nativeLog("W", "serveFile 404/403: " + file.getAbsolutePath());
            sendSimple(out, 404, "Not Found", "file not found", corsOrigin);
            return;
        }
        long fileLen = file.length();
        long start = 0;
        long end = fileLen - 1;
        boolean partial = false;
        if (range != null && range.startsWith("bytes=")) {
            String spec = range.substring(6).trim();
            int comma = spec.indexOf(',');
            if (comma >= 0) spec = spec.substring(0, comma);
            int dash = spec.indexOf('-');
            if (dash >= 0) {
                try {
                    String s1 = spec.substring(0, dash).trim();
                    String s2 = spec.substring(dash + 1).trim();
                    if (!s1.isEmpty()) {
                        start = Long.parseLong(s1);
                        if (!s2.isEmpty()) end = Math.min(Long.parseLong(s2), fileLen - 1);
                        else end = fileLen - 1;
                    } else if (!s2.isEmpty()) {
                        long suffix = Long.parseLong(s2);
                        start = Math.max(0, fileLen - suffix);
                        end = fileLen - 1;
                    }
                    partial = true;
                } catch (NumberFormatException ignored) {}
            }
        }
        if (start < 0 || start >= fileLen || end < start) {
            sendSimple(out, 416, "Range Not Satisfiable", "range error", corsOrigin);
            return;
        }
        long length = end - start + 1;
        String mime = mimeOf(file.getName());
        StringBuilder head = new StringBuilder();
        head.append(partial ? "HTTP/1.1 206 Partial Content" : "HTTP/1.1 200 OK").append("\r\n");
        head.append("Content-Type: ").append(mime).append("\r\n");
        head.append("Content-Length: ").append(length).append("\r\n");
        head.append("Accept-Ranges: bytes\r\n");
        if (partial) head.append("Content-Range: bytes ").append(start).append("-").append(end).append("/").append(fileLen).append("\r\n");
        head.append("Access-Control-Allow-Origin: ").append(corsOrigin).append("\r\n");
        head.append("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n");
        head.append("Cache-Control: no-cache\r\n");
        head.append("Connection: close\r\n\r\n");
        out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        if (!"HEAD".equals(method)) {
            try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
                raf.seek(start);
                byte[] buf = new byte[64 * 1024];
                long remaining = length;
                while (remaining > 0) {
                    int toRead = (int) Math.min(buf.length, remaining);
                    int n = raf.read(buf, 0, toRead);
                    if (n <= 0) break;
                    out.write(buf, 0, n);
                    remaining -= n;
                }
            }
        }
        out.flush();
    }

    private void proxyUrl(String method, String url, Map<String, String> inHeaders, OutputStream out, String corsOrigin) throws IOException {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(url);
            nativeLog("I", "proxy request method=" + method + " host=" + u.getHost() + " path=" + u.getPath() + " range=" + inHeaders.get("range"));
            // CDN 域名：系统全局 HTTP 代理/VPN 会掐断 CDN 的 TLS 握手（即使绑定非 VPN 网络，
            // Network.openConnection 仍会套用全局代理）。这里用底层网络 SocketFactory 自建
            // SSLSocket 直连并手动完成 HTTP/1.1，彻底绕过系统代理。
            if (isMediaCdnHost(u.getHost())) {
                serveCdnDirect(method, url, inHeaders, out, corsOrigin);
                return;
            }
            conn = openRaw(url, true);
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("Accept-Encoding", "identity");
            if (isAsmrHost(u.getHost())) {
                conn.setRequestProperty("Referer", "https://asmr.one/");
                conn.setRequestProperty("Origin", "https://asmr.one");
            }
            String range = inHeaders.get("range");
            if (range != null) conn.setRequestProperty("Range", range);
            int code = conn.getResponseCode();
            if (code >= 400) {
                sendSimple(out, 502, "Bad Gateway", "upstream " + code, corsOrigin);
                return;
            }
            String contentType = conn.getContentType();
            long contentLength = conn.getContentLengthLong();
            String contentRange = conn.getHeaderField("Content-Range");
            StringBuilder head = new StringBuilder();
            head.append("HTTP/1.1 ").append(code).append(code == 206 ? " Partial Content" : " OK").append("\r\n");
            head.append("Content-Type: ").append(contentType != null ? contentType : "application/octet-stream").append("\r\n");
            if (contentLength >= 0) head.append("Content-Length: ").append(contentLength).append("\r\n");
            if (contentRange != null) head.append("Content-Range: ").append(contentRange).append("\r\n");
            head.append("Accept-Ranges: bytes\r\n");
            head.append("Access-Control-Allow-Origin: ").append(corsOrigin).append("\r\n");
            head.append("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n");
            head.append("Connection: close\r\n\r\n");
            out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
            if (!"HEAD".equals(method)) {
                InputStream is = conn.getInputStream();
                byte[] buf = new byte[64 * 1024];
                boolean firstChunk = true;
                int n;
                while ((n = is.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    if (firstChunk) { out.flush(); firstChunk = false; }
                }
                try { is.close(); } catch (Exception ignored) {}
            }
            out.flush();
        } catch (IOException e) {
            nativeLog("W", "proxy error url=" + url + " err=" + e);
            try { sendSimple(out, 502, "Bad Gateway", "proxy error: " + e.getMessage(), corsOrigin); } catch (Exception ignored) {}
        } finally {
            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
        }
    }

    // ======================= CDN 连接池、能力探测与预热 =======================

    private volatile long directBindBlockedUntil = 0L;
    private volatile String lastNetSig = "";
    private final Map<String, Long> lastPrewarmAt = new ConcurrentHashMap<>();

    private boolean hasActiveVpn() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(android.content.Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return true;
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private void syncNetworkTopology() {
        try {
            boolean vpn = hasActiveVpn();
            List<Network> dns = findDirectNetworks();
            StringBuilder sb = new StringBuilder();
            sb.append(vpn ? "v1:" : "v0:");
            for (Network n : dns) sb.append(n.toString()).append(',');
            String sig = sb.toString();
            if (!sig.equals(lastNetSig)) {
                lastNetSig = sig;
                directBindBlockedUntil = 0L;
                cdnAddrCache.clear();
                lastPrewarmAt.clear();
            }
        } catch (Throwable ignored) {}
    }

    private boolean isDirectBindBlockedCached() {
        syncNetworkTopology();
        return System.currentTimeMillis() < directBindBlockedUntil;
    }

    private boolean shouldUsePooledDefaultForCdn() {
        syncNetworkTopology();
        if (!hasActiveVpn()) return true;
        return System.currentTimeMillis() < directBindBlockedUntil;
    }

    /**
     * 快速探测系统是否禁止非 VPN 网卡显式绑定（如 Android 16 返回 EPERM）。
     * 使用 Network.bindSocket() 本地系统调用，不发网络包，耗时 < 1ms；确认被禁后缓存 5 分钟。
     */
    private boolean probeDirectBindBlocked() {
        if (shouldUsePooledDefaultForCdn()) return true;
        List<Network> dns = findDirectNetworks();
        if (dns.isEmpty()) return true;
        boolean sawEperm = false;
        for (Network dn : dns) {
            Socket testSock = null;
            try {
                testSock = new Socket();
                dn.bindSocket(testSock);
                return false;
            } catch (Exception ex) {
                String msg = String.valueOf(ex);
                if (msg.contains("EPERM") || msg.contains("Operation not permitted")) {
                    sawEperm = true;
                }
            } finally {
                try { if (testSock != null) testSock.close(); } catch (Exception ignored) {}
            }
        }
        if (sawEperm) {
            // 不再使用进程级 bindProcessToNetwork（并发下会干扰同进程走 VPN 的 API 请求）
            directBindBlockedUntil = System.currentTimeMillis() + 5 * 60 * 1000L;
            nativeLog("I", "CDN direct bind blocked by OS (EPERM), switching to pooled default network");
            return true;
        }
        return false;
    }

    private static void drainQuietly(InputStream in) {
        if (in == null) return;
        try {
            byte[] skip = new byte[2048];
            int total = 0;
            while (total < 16384) {
                int n = in.read(skip);
                if (n <= 0) break;
                total += n;
            }
        } catch (Exception ignored) {
        } finally {
            try { in.close(); } catch (Exception ignored) {}
        }
    }

    private HttpURLConnection openPooledCdnConnection(String urlStr, String range, String cookie, String refererOverride, String method, boolean noProxy) throws IOException {
        String current = urlStr;
        for (int redirects = 0; redirects < 6; redirects++) {
            URL url = new URL(current);
            String host = url.getHost();
            HttpURLConnection conn = (HttpURLConnection) (noProxy ? url.openConnection(Proxy.NO_PROXY) : url.openConnection());
            conn.setRequestMethod(method);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("Accept-Encoding", "identity");
            conn.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
            conn.setRequestProperty("Connection", "keep-alive");
            if (isAsmrHost(host)) {
                conn.setRequestProperty("Referer", "https://asmr.one/");
                conn.setRequestProperty("Origin", "https://asmr.one");
            } else if (refererOverride != null && !refererOverride.isEmpty()) {
                conn.setRequestProperty("Referer", refererOverride);
            }
            if (cookie != null && !cookie.isEmpty()) conn.setRequestProperty("Cookie", cookie);
            if (range != null && !range.isEmpty()) conn.setRequestProperty("Range", range);
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                drainQuietly(conn.getInputStream());
                if (loc == null) throw new IOException("redirect without location");
                current = new URL(url, loc).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("too many redirects");
    }

    /**
     * 走默认网络（含 VPN TUN / 域名分流 / HTTP/2 & Keep-Alive 连接池 / TLS 会话复用）代理 CDN 音频。
     * 返回 true 表示已处理（或响应头已发出）；返回 false 表示发头前即失败，可退回原始直连兜底。
     */
    private boolean serveCdnPooled(String method, String url, Map<String, String> inHeaders, OutputStream out, String corsOrigin) {
        HttpURLConnection conn = null;
        boolean headersSent = false;
        boolean keepAliveSafe = false;
        long t0 = System.currentTimeMillis();
        String host = "";
        String range = inHeaders.get("range");
        try {
            host = new URL(url).getHost();
            try {
                conn = openPooledCdnConnection(url, range, null, null, method, true);
            } catch (IOException firstErr) {
                nativeLog("W", "CDN pooled no-proxy failed host=" + host + " err=" + firstErr + ", retry default proxy");
                conn = openPooledCdnConnection(url, range, null, null, method, false);
            }
            int code = conn.getResponseCode();
            long ttfb = System.currentTimeMillis() - t0;
            nativeLog("I", "CDN pooled status=" + code + " ttfbMs=" + ttfb + " host=" + host + " range=" + range);
            if (code >= 400) {
                drainQuietly(conn.getErrorStream());
                keepAliveSafe = true;
                if (code == 404 || code == 416) {
                    sendSimple(out, code, code == 404 ? "Not Found" : "Range Not Satisfiable", "upstream " + code, corsOrigin);
                    return true;
                }
                return false;
            }
            String ct = conn.getContentType();
            long cl = conn.getContentLengthLong();
            String cr = conn.getHeaderField("Content-Range");
            StringBuilder head = new StringBuilder();
            head.append("HTTP/1.1 ").append(code).append(code == 206 ? " Partial Content" : " OK").append("\r\n");
            head.append("Content-Type: ").append(ct != null ? ct : "application/octet-stream").append("\r\n");
            if (cl >= 0) head.append("Content-Length: ").append(cl).append("\r\n");
            if (cr != null) head.append("Content-Range: ").append(cr).append("\r\n");
            head.append("Accept-Ranges: bytes\r\n");
            head.append("Access-Control-Allow-Origin: ").append(corsOrigin).append("\r\n");
            head.append("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n");
            head.append("Connection: close\r\n\r\n");
            out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
            headersSent = true;
            if (!"HEAD".equals(method)) {
                InputStream is = conn.getInputStream();
                byte[] buf = new byte[32 * 1024];
                boolean firstChunk = true;
                int n;
                try {
                    while ((n = is.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        if (firstChunk) { out.flush(); firstChunk = false; }
                    }
                    keepAliveSafe = true;
                } finally {
                    try { is.close(); } catch (Exception ignored) {}
                }
            } else {
                drainQuietly(conn.getInputStream());
                keepAliveSafe = true;
            }
            out.flush();
            return true;
        } catch (Exception e) {
            String msg = String.valueOf(e);
            if (!(msg.contains("Broken pipe") || msg.contains("Connection reset") || msg.contains("Socket closed"))) {
                nativeLog("W", "CDN pooled error host=" + host + " err=" + e);
            }
            return headersSent;
        } finally {
            // 仅在流未读完或出错时断开底层连接；读完/HEAD 时保持连接归还连接池以复用 TLS/HTTP2
            if (conn != null && !keepAliveSafe) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    @PluginMethod
    public void prewarmCdn(PluginCall call) {
        List<String> targetUrls = new ArrayList<>();
        String single = call.getString("url");
        if (single != null && !single.isEmpty()) targetUrls.add(single);
        JSArray arr = call.getArray("urls");
        if (arr != null) {
            for (int i = 0; i < arr.length() && targetUrls.size() < 4; i++) {
                try {
                    String u = arr.getString(i);
                    if (u != null && !u.isEmpty()) targetUrls.add(u);
                } catch (Exception ignored) {}
            }
        }
        resolveBool(call, true);
        if (targetUrls.isEmpty()) return;

        pool.execute(() -> {
            long now = System.currentTimeMillis();
            syncNetworkTopology();
            boolean usePooled = shouldUsePooledDefaultForCdn() || probeDirectBindBlocked();
            List<String> doneHosts = new ArrayList<>();
            for (String u : targetUrls) {
                try {
                    URL parsed = new URL(u);
                    String host = parsed.getHost();
                    if (!isMediaCdnHost(host) || doneHosts.contains(host)) continue;
                    doneHosts.add(host);
                    Long prev = lastPrewarmAt.get(host);
                    if (prev != null && now - prev < 45_000L) continue;
                    lastPrewarmAt.put(host, now);
                    long t0 = System.currentTimeMillis();
                    if (usePooled) {
                        HttpURLConnection conn = null;
                        try {
                            conn = openPooledCdnConnection(u, null, null, null, "HEAD", true);
                            int code = conn.getResponseCode();
                            drainQuietly(code >= 400 ? conn.getErrorStream() : conn.getInputStream());
                            nativeLog("I", "CDN prewarm pooled host=" + host + " status=" + code + " ms=" + (System.currentTimeMillis() - t0));
                        } catch (Exception pe) {
                            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
                            nativeLog("W", "CDN prewarm pooled failed host=" + host + " err=" + pe);
                        }
                    } else {
                        InetAddress addr = resolveRealCdnAddress(host);
                        nativeLog("I", "CDN prewarm direct host=" + host + " addr=" + addr.getHostAddress() + " ms=" + (System.currentTimeMillis() - t0));
                    }
                    if (doneHosts.size() >= 2) break;
                } catch (Exception ignored) {}
            }
        });
    }

    // ======================= CDN 直连 HTTPS 客户端（绕过系统代理/VPN） =======================

    private static class DirectResponse {
        int status;
        String reason = "";
        final Map<String, String> headers = new HashMap<>();
        BufferedInputStream body;
        Socket socket;

        void close() {
            try { if (body != null) body.close(); } catch (Exception ignored) {}
            try { if (socket != null) socket.close(); } catch (Exception ignored) {}
        }
    }

    private DirectResponse openDirectHttps(String urlStr, String range, String cookie, String refererOverride, String method) throws IOException {
        String current = urlStr;
        for (int redirects = 0; redirects < 6; redirects++) {
            URL url = new URL(current);
            String host = url.getHost();
            boolean https = "https".equalsIgnoreCase(url.getProtocol());
            int port = url.getPort() != -1 ? url.getPort() : (https ? 443 : 80);
            DirectResponse resp = new DirectResponse();
            Socket raw = null;
            try {
                // VPN 开启时应用内 DNS 可能返回 fake-IP（198.18.x），只有隧道内可达；
                // 绑定底层网络直连必须使用真实公网 IP，否则会连接超时。
                InetAddress realAddr = resolveRealCdnAddress(host);
                String lastBindErr = null;
                boolean sawEperm = false;
                if (!isDirectBindBlockedCached()) {
                    for (Network dn : findDirectNetworks()) {
                        Socket cand = null;
                        try {
                            cand = dn.getSocketFactory().createSocket();
                            cand.connect(new java.net.InetSocketAddress(realAddr, port), 15000);
                            raw = cand;
                            nativeLog("I", "CDN direct connected net=" + dn + " addr=" + realAddr.getHostAddress() + ":" + port);
                            break;
                        } catch (Exception bex) {
                            lastBindErr = String.valueOf(bex);
                            if (lastBindErr.contains("EPERM") || lastBindErr.contains("Operation not permitted")) sawEperm = true;
                            nativeLog("W", "CDN direct net failed net=" + dn + " err=" + bex);
                            try { if (cand != null) cand.close(); } catch (Exception ignored) {}
                        }
                    }
                    if (raw == null && sawEperm) {
                        // 避免调用进程级 bindProcessToNetwork 污染并发中的 VPN API 请求；缓存禁止直连标记并平滑回退默认网络
                        directBindBlockedUntil = System.currentTimeMillis() + 5 * 60 * 1000L;
                    }
                }
                if (raw == null) {
                    // Android 16 真机上显式 bindSocket 可能全部 EPERM：退回默认网络（VPN/VPN 直连路由）上的真实 IP Socket
                    Socket fallback = new Socket();
                    fallback.connect(new java.net.InetSocketAddress(realAddr, port), 10000);
                    raw = fallback;
                    nativeLog("W", "CDN explicit direct unavailable (" + lastBindErr + "), fallback default-network socket addr=" + realAddr.getHostAddress() + ":" + port);
                }
                Socket s = raw;
                if (https) {
                    SSLSocket ssl = (SSLSocket) SSLContext.getDefault().getSocketFactory().createSocket(raw, host, port, true);
                    ssl.setSoTimeout(60000);
                    ssl.startHandshake();
                    s = ssl;
                } else {
                    raw.setSoTimeout(60000);
                }
                resp.socket = s;
                OutputStream os = s.getOutputStream();
                String file = url.getFile();
                if (file == null || file.isEmpty()) file = "/";
                StringBuilder req = new StringBuilder();
                req.append(method).append(' ').append(file).append(" HTTP/1.1\r\n");
                req.append("Host: ").append(host);
                if (url.getPort() != -1) req.append(':').append(url.getPort());
                req.append("\r\n");
                req.append("User-Agent: ").append(UA).append("\r\n");
                req.append("Accept: */*\r\n");
                req.append("Accept-Encoding: identity\r\n");
                req.append("Accept-Language: zh-CN,zh;q=0.9,en;q=0.8\r\n");
                if (isAsmrHost(host)) {
                    req.append("Referer: https://asmr.one/\r\n");
                    req.append("Origin: https://asmr.one\r\n");
                } else if (refererOverride != null && !refererOverride.isEmpty()) {
                    req.append("Referer: ").append(refererOverride).append("\r\n");
                }
                if (cookie != null && !cookie.isEmpty()) req.append("Cookie: ").append(cookie).append("\r\n");
                if (range != null && !range.isEmpty()) req.append("Range: ").append(range).append("\r\n");
                req.append("Connection: close\r\n\r\n");
                os.write(req.toString().getBytes(StandardCharsets.ISO_8859_1));
                os.flush();

                BufferedInputStream in = new BufferedInputStream(s.getInputStream(), 65536);
                String statusLine = readLine(in);
                if (statusLine == null || statusLine.isEmpty()) throw new IOException("empty response");
                String[] parts = statusLine.split(" ", 3);
                if (parts.length < 2) throw new IOException("bad status: " + statusLine);
                resp.status = Integer.parseInt(parts[1]);
                resp.reason = parts.length > 2 ? parts[2] : "";
                String line;
                while ((line = readLine(in)) != null && !line.isEmpty()) {
                    int idx = line.indexOf(':');
                    if (idx > 0) {
                        resp.headers.put(line.substring(0, idx).trim().toLowerCase(Locale.ROOT), line.substring(idx + 1).trim());
                    }
                }
                String loc = resp.headers.get("location");
                if ((resp.status == 301 || resp.status == 302 || resp.status == 303 || resp.status == 307 || resp.status == 308) && loc != null) {
                    resp.close();
                    current = new URL(url, loc).toString();
                    continue;
                }
                resp.body = in;
                return resp;
            } catch (Exception e) {
                try { resp.close(); } catch (Exception ignored) {}
                try { if (raw != null) raw.close(); } catch (Exception ignored) {}
                // 连接失败时丢弃缓存地址，下次重新 DoH 解析并探测其它 IP
                cdnAddrCache.remove(host);
                if (e instanceof IOException) throw (IOException) e;
                throw new IOException(e.toString());
            }
        }
        throw new IOException("too many redirects");
    }

    private static class CachedCdnAddr {
        final InetAddress addr;
        final long at;
        CachedCdnAddr(InetAddress addr, long at) { this.addr = addr; this.at = at; }
    }

    private final Map<String, CachedCdnAddr> cdnAddrCache = new ConcurrentHashMap<>();

    private String dohHttpGet(String urlStr) throws IOException {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setRequestProperty("Accept", "application/dns-json");
            conn.setRequestProperty("User-Agent", UA);
            int code = conn.getResponseCode();
            if (code != 200) throw new IOException("DoH HTTP " + code);
            InputStream in = conn.getInputStream();
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            in.close();
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
        }
    }

    private InetAddress resolveRealCdnAddress(String host) throws IOException {
        long now = System.currentTimeMillis();
        CachedCdnAddr cached = cdnAddrCache.get(host);
        if (cached != null && now - cached.at < 10 * 60 * 1000L) return cached.addr;
        String enc = URLEncoder.encode(host, "UTF-8");
        String[] endpoints = {
            "https://dns.alidns.com/resolve?name=" + enc + "&type=A",
            "https://dns.google/resolve?name=" + enc + "&type=A"
        };
        List<InetAddress> candidates = new ArrayList<>();
        for (String ep : endpoints) {
            try {
                String body = dohHttpGet(ep);
                JSONObject obj = new JSONObject(body);
                JSONArray answers = obj.optJSONArray("Answer");
                if (answers == null) continue;
                for (int i = 0; i < answers.length(); i++) {
                    JSONObject a = answers.optJSONObject(i);
                    if (a == null || a.optInt("type", 0) != 1) continue;
                    String ip = a.optString("data", "").trim();
                    if (!ip.matches("^\\d{1,3}(\\.\\d{1,3}){3}$")) continue;
                    InetAddress addr = InetAddress.getByName(ip);
                    if (!candidates.contains(addr)) candidates.add(addr);
                }
                if (!candidates.isEmpty()) {
                    nativeLog("I", "CDN doh " + host + " -> " + candidates.size() + " ips via " + (ep.contains("alidns") ? "alidns" : "google"));
                    break;
                }
            } catch (Exception e) {
                nativeLog("W", "DoH failed host=" + host + " endpoint=" + ep + " err=" + e);
            }
        }
        if (!candidates.isEmpty()) {
            InetAddress chosen = candidates.get(0);
            if (!isDirectBindBlockedCached()) {
                // 按优先级逐个候选网络 × 候选 IP 做 TCP 443 探测（2.5s），选出系统允许绑定的网络与可达 IP
                for (Network dn : findDirectNetworks()) {
                    for (InetAddress addr : candidates) {
                        Socket probe = null;
                        try {
                            probe = dn.getSocketFactory().createSocket();
                            probe.connect(new java.net.InetSocketAddress(addr, 443), 2500);
                            chosen = addr;
                            cdnAddrCache.put(host, new CachedCdnAddr(chosen, now));
                            nativeLog("I", "CDN pick reachable " + host + " -> " + chosen.getHostAddress() + " via net=" + dn);
                            return chosen;
                        } catch (Exception pex) {
                            nativeLog("W", "CDN probe fail net=" + dn + " ip=" + addr.getHostAddress() + " err=" + pex);
                        } finally {
                            try { if (probe != null) probe.close(); } catch (Exception ignored) {}
                        }
                    }
                }
            }
            // 显式绑定全部失败（如 Android 16 EPERM）：退回默认网络（VPN 路由）探测真实 IP 并写入缓存
            for (InetAddress addr : candidates) {
                Socket probe = null;
                try {
                    probe = new Socket();
                    probe.connect(new java.net.InetSocketAddress(addr, 443), 2500);
                    chosen = addr;
                    cdnAddrCache.put(host, new CachedCdnAddr(chosen, now));
                    nativeLog("I", "CDN pick reachable via default network " + host + " -> " + chosen.getHostAddress());
                    return chosen;
                } catch (Exception pex) {
                    nativeLog("W", "CDN default-network probe fail ip=" + addr.getHostAddress() + " err=" + pex);
                } finally {
                    try { if (probe != null) probe.close(); } catch (Exception ignored) {}
                }
            }
            // 探测全失败也先返回第一个，但不长缓存，下次请求重新解析
            nativeLog("W", "CDN probe all failed, try first " + chosen.getHostAddress());
            return chosen;
        }
        // DoH 不可用时退回系统 DNS（无 VPN 或 VPN 返回真实 IP 的场景）
        InetAddress[] sys = InetAddress.getAllByName(host);
        if (sys != null && sys.length > 0) {
            nativeLog("W", "CDN DoH unavailable, fallback system DNS " + host + " -> " + sys[0].getHostAddress());
            return sys[0];
        }
        throw new IOException("cannot resolve " + host);
    }

    private void serveCdnDirect(String method, String url, Map<String, String> inHeaders, OutputStream out, String corsOrigin) throws IOException {
        if (shouldUsePooledDefaultForCdn() || probeDirectBindBlocked()) {
            if (serveCdnPooled(method, url, inHeaders, out, corsOrigin)) return;
        }
        serveCdnRawDirect(method, url, inHeaders, out, corsOrigin);
    }

    private void serveCdnRawDirect(String method, String url, Map<String, String> inHeaders, OutputStream out, String corsOrigin) throws IOException {
        DirectResponse resp = null;
        boolean headersSent = false;
        long t0 = System.currentTimeMillis();
        try {
            resp = openDirectHttps(url, inHeaders.get("range"), null, null, method);
            nativeLog("I", "CDN raw direct status=" + resp.status + " ttfbMs=" + (System.currentTimeMillis() - t0) + " host=" + new URL(url).getHost());
            if (resp.status >= 400) {
                sendSimple(out, 502, "Bad Gateway", "upstream " + resp.status, corsOrigin);
                return;
            }
            String ct = resp.headers.get("content-type");
            String cl = resp.headers.get("content-length");
            String cr = resp.headers.get("content-range");
            StringBuilder head = new StringBuilder();
            head.append("HTTP/1.1 ").append(resp.status).append(' ');
            head.append(resp.reason == null || resp.reason.isEmpty() ? (resp.status == 206 ? "Partial Content" : "OK") : resp.reason).append("\r\n");
            head.append("Content-Type: ").append(ct != null ? ct : "application/octet-stream").append("\r\n");
            if (cl != null) head.append("Content-Length: ").append(cl).append("\r\n");
            if (cr != null) head.append("Content-Range: ").append(cr).append("\r\n");
            head.append("Accept-Ranges: bytes\r\n");
            head.append("Access-Control-Allow-Origin: ").append(corsOrigin).append("\r\n");
            head.append("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n");
            head.append("Connection: close\r\n\r\n");
            out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
            headersSent = true;
            if (!"HEAD".equals(method) && resp.body != null) {
                String te = resp.headers.get("transfer-encoding");
                boolean chunked = te != null && te.toLowerCase(Locale.ROOT).contains("chunked");
                byte[] buf = new byte[32 * 1024];
                boolean firstChunk = true;
                if (chunked) {
                    while (true) {
                        String sizeLine = readLine(resp.body);
                        if (sizeLine == null) break;
                        int semi = sizeLine.indexOf(';');
                        if (semi >= 0) sizeLine = sizeLine.substring(0, semi);
                        long size;
                        try { size = Long.parseLong(sizeLine.trim(), 16); } catch (Exception ex) { break; }
                        if (size == 0) {
                            String trailer;
                            while ((trailer = readLine(resp.body)) != null && !trailer.isEmpty()) {}
                            break;
                        }
                        long remaining = size;
                        while (remaining > 0) {
                            int n = resp.body.read(buf, 0, (int) Math.min(buf.length, remaining));
                            if (n <= 0) break;
                            out.write(buf, 0, n);
                            if (firstChunk) { out.flush(); firstChunk = false; }
                            remaining -= n;
                        }
                        readLine(resp.body);
                    }
                } else if (cl != null) {
                    long remaining;
                    try { remaining = Long.parseLong(cl.trim()); } catch (Exception ex) { remaining = -1; }
                    if (remaining >= 0) {
                        while (remaining > 0) {
                            int n = resp.body.read(buf, 0, (int) Math.min(buf.length, remaining));
                            if (n <= 0) break;
                            out.write(buf, 0, n);
                            if (firstChunk) { out.flush(); firstChunk = false; }
                            remaining -= n;
                        }
                    } else {
                        int n;
                        while ((n = resp.body.read(buf)) > 0) {
                            out.write(buf, 0, n);
                            if (firstChunk) { out.flush(); firstChunk = false; }
                        }
                    }
                } else {
                    int n;
                    while ((n = resp.body.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        if (firstChunk) { out.flush(); firstChunk = false; }
                    }
                }
                out.flush();
            }
        } catch (Exception e) {
            nativeLog("W", "CDN raw direct error url=" + url + " err=" + e);
            if (!headersSent) {
                try { sendSimple(out, 502, "Bad Gateway", "proxy error: " + e.getMessage(), corsOrigin); } catch (Exception ignored) {}
            }
        } finally {
            if (resp != null) resp.close();
        }
    }
}
