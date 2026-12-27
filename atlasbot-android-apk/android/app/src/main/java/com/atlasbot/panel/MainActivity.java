package com.atlasbot.panel;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.webkit.DownloadListener;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Shows the Atlas Bot control panel. The server runs on this phone inside {@link NodeService}
 * and listens only on http://127.0.0.1:3000.
 */
public class MainActivity extends Activity {

    private static final String PANEL_URL = "http://127.0.0.1:3000/";
    private static final int REQUEST_FILE = 1001;
    private static final int REQUEST_NOTIFICATIONS = 1002;

    private WebView webView;
    private ValueCallback<Uri[]> pendingFileCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Android 13+ asks before showing the service notification.
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQUEST_NOTIFICATIONS);
        }

        NodeService.start(this);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        // The panel keeps the chosen UI language in localStorage.
        settings.setDomStorageEnabled(true);

        webView.setWebViewClient(new PanelWebViewClient());
        webView.setWebChromeClient(new PanelChromeClient());
        webView.setDownloadListener(new PanelDownloadListener());

        if (savedInstanceState != null && webView.restoreState(savedInstanceState) != null) {
            return;
        }
        webView.loadUrl(PANEL_URL);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    protected void onResume() {
        super.onResume();
        webView.onResume();
    }

    @Override
    protected void onPause() {
        webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_FILE && pendingFileCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            pendingFileCallback.onReceiveValue(results);
            pendingFileCallback = null;
        }
    }

    private static boolean isPanelHost(String host) {
        return "127.0.0.1".equals(host) || "localhost".equals(host);
    }

    private void openExternal(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException ignored) {
            // No installed app can open this link.
        }
    }

    private void showToast(final String message) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show());
    }

    /** Shown while the server is still starting. It retries every 2 seconds. */
    private String startingPage() {
        return "<!doctype html><html lang=\"tr\"><head><meta charset=\"utf-8\">"
            + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
            + "<style>body{background:#0B0F17;color:#e2e8f0;font-family:sans-serif;margin:0;"
            + "min-height:100vh;display:flex;align-items:center;justify-content:center;"
            + "text-align:center;padding:24px;box-sizing:border-box}"
            + "a{color:#34d399}</style></head><body><div>"
            + "<h2>Atlas Bot başlatılıyor…</h2>"
            + "<p>Sunucu hazır olunca bu ekran otomatik açılır.</p>"
            + "<p><a href=\"" + PANEL_URL + "\">Hemen dene</a></p>"
            + "</div><script>setTimeout(function(){location.replace('" + PANEL_URL + "');},2000);</script>"
            + "</body></html>";
    }

    private final class PanelWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (isPanelHost(uri.getHost())) {
                return false;
            }
            // Links to other sites open in the browser, not inside the panel.
            openExternal(uri);
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) {
                view.loadDataWithBaseURL(null, startingPage(), "text/html", "UTF-8", null);
            }
        }
    }

    private final class PanelChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback,
                                         WebChromeClient.FileChooserParams params) {
            if (pendingFileCallback != null) {
                pendingFileCallback.onReceiveValue(null);
            }
            pendingFileCallback = filePathCallback;
            try {
                startActivityForResult(params.createIntent(), REQUEST_FILE);
            } catch (ActivityNotFoundException e) {
                pendingFileCallback = null;
                return false;
            }
            return true;
        }
    }

    private final class PanelDownloadListener implements DownloadListener {
        @Override
        public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                    String mimeType, long contentLength) {
            final String fileName = URLUtil.guessFileName(url, contentDisposition, mimeType);
            new Thread(() -> saveToDownloads(url, fileName, mimeType)).start();
        }
    }

    private void saveToDownloads(String url, String fileName, String mimeType) {
        HttpURLConnection connection = null;
        Uri target = null;
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(60000);
            int code = connection.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                throw new IllegalStateException("HTTP " + code);
            }

            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            target = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (target == null) {
                throw new IllegalStateException("cannot create file");
            }

            try (InputStream in = connection.getInputStream();
                 OutputStream out = getContentResolver().openOutputStream(target)) {
                if (out == null) {
                    throw new IllegalStateException("cannot open file");
                }
                byte[] buffer = new byte[8192];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                }
            }

            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            getContentResolver().update(target, done, null, null);
            showToast("Kaydedildi: " + fileName);
        } catch (Exception e) {
            if (target != null) {
                getContentResolver().delete(target, null, null);
            }
            showToast("İndirme başarısız: " + e.getMessage());
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }
}
