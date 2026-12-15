package com.smartgpx.app;

import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.io.PrintWriter;
import java.io.StringWriter;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "SmartGPX";
    private static final String PREFS = "smartgpx_crash";
    private static final String KEY_REPORT = "last_crash";
    private boolean relaunchPending = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        installUncaughtExceptionRecorder();
        super.onCreate(savedInstanceState);

        if (bridge == null) return;

        bridge.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    deliverPendingReport(webView);
                }

                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    // Debounce: one recreate at a time, but allow another after the screen comes back.
                    if (relaunchPending) return true;
                    relaunchPending = true;
                    boolean didCrash = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail.didCrash();
                    String reason = didCrash
                        ? "WebView renderer crashed"
                        : "WebView renderer was killed by Android (out of memory)";
                    saveReport("webview", reason);
                    Log.e(TAG, reason);
                    // Returning true keeps the app process alive; restart the screen instead of crashing.
                    runOnUiThread(() -> {
                        try {
                            recreate();
                        } finally {
                            // If recreate did not replace this Activity, allow a later retry.
                            view.postDelayed(() -> relaunchPending = false, 2500);
                        }
                    });
                    return true;
                }
            }
        );
    }

    private void installUncaughtExceptionRecorder() {
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            StringWriter sw = new StringWriter();
            error.printStackTrace(new PrintWriter(sw));
            String trace = sw.toString();
            saveReport("native", trace.length() > 3000 ? trace.substring(0, 3000) : trace);
            if (previous != null) previous.uncaughtException(thread, error);
        });
    }

    private void saveReport(String kind, String message) {
        try {
            JSONObject report = new JSONObject();
            report.put("kind", kind);
            report.put("message", message);
            report.put("at", System.currentTimeMillis());
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_REPORT, report.toString()).commit();
        } catch (Exception ignored) {
            // Best effort only.
        }
    }

    private void deliverPendingReport(WebView webView) {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String report = prefs.getString(KEY_REPORT, null);
        if (report == null) return;
        prefs.edit().remove(KEY_REPORT).apply();
        String js =
            "window.__smartgpxNativeCrash=" + report + ";" +
            "window.dispatchEvent(new CustomEvent('smartgpx-native-crash',{detail:window.__smartgpxNativeCrash}));";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }
}
