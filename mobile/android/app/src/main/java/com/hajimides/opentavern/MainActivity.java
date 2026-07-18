package com.hajimides.opentavern;

import android.os.Bundle;
import android.util.Log;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

/**
 * Starts the local reverse proxy on 127.0.0.1:8787 and injects its base URL
 * into the WebView as window.__OT_PROXY_BASE__.
 * Also exposes OpenTavernNative for export/download (WebView ignores a[download]).
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "OpenTavernMain";
    private LocalProxyServer proxyServer;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        registerNativeBridge();
        startProxy();
        injectProxyBaseWhenReady();
    }

    private void registerNativeBridge() {
        try {
            Bridge bridge = getBridge();
            if (bridge == null) {
                return;
            }
            WebView webView = bridge.getWebView();
            if (webView == null) {
                return;
            }
            webView.addJavascriptInterface(new OtAndroidBridge(this), "OpenTavernNative");
            Log.i(TAG, "OpenTavernNative bridge registered");
        } catch (Exception e) {
            Log.e(TAG, "Failed to register OpenTavernNative: " + e.getMessage(), e);
        }
    }

    @Override
    public void onDestroy() {
        stopProxy();
        super.onDestroy();
    }

    private void startProxy() {
        try {
            proxyServer = new LocalProxyServer(LocalProxyServer.DEFAULT_PORT);
            proxyServer.start();
            Log.i(TAG, "Local proxy started on port " + LocalProxyServer.DEFAULT_PORT);
        } catch (Exception e) {
            Log.e(TAG, "Failed to start local proxy: " + e.getMessage(), e);
            proxyServer = null;
        }
    }

    private void stopProxy() {
        if (proxyServer != null) {
            try {
                proxyServer.stop();
            } catch (Exception e) {
                Log.w(TAG, "Error stopping proxy: " + e.getMessage());
            }
            proxyServer = null;
        }
    }

    private void injectProxyBaseWhenReady() {
        final Bridge bridge = this.getBridge();
        if (bridge == null) {
            return;
        }
        final WebView webView = bridge.getWebView();
        if (webView == null) {
            return;
        }
        // Re-inject after load in case SPA/bootstrap races with first paint.
        webView.post(() -> injectProxyJs(webView));
        webView.postDelayed(() -> injectProxyJs(webView), 500);
        webView.postDelayed(() -> injectProxyJs(webView), 2000);
    }

    private void injectProxyJs(WebView webView) {
        if (webView == null) {
            return;
        }
        int port = proxyServer != null && proxyServer.isRunning()
                ? proxyServer.getPort()
                : LocalProxyServer.DEFAULT_PORT;
        String base = "http://127.0.0.1:" + port;
        String js = "(function(){try{"
                + "window.__OT_PROXY_BASE__='" + base + "';"
                + "window.__OT_IS_ANDROID_SHELL__=true;"
                + "localStorage.setItem('ot_proxy_base','" + base + "');"
                + "}catch(e){}})();";
        webView.evaluateJavascript(js, null);
    }
}
