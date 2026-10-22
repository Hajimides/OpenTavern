package com.hajimides.opentavern;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.webkit.WebView;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Collections;

/**
 * Starts the local reverse proxy on 127.0.0.1:8787 and injects its base URL
 * into the WebView as window.__OT_PROXY_BASE__.
 * Also exposes OpenTavernNative for export/download (WebView ignores a[download]).
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "OpenTavernMain";
    private static final String APP_ORIGIN = "https://localhost";
    private LocalProxyServer proxyServer;
    private OtAndroidBridge nativeBridge;
    // Picker results can arrive in a recreated Activity; the export service outlives both.
    private final ActivityResultLauncher<Intent> saveDocumentLauncher =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result ->
                    OtAndroidBridge.get(this).onSaveDocumentResult(result.getResultCode(), result.getData()));
    private final OtAndroidBridge.UiHost exportHost = new OtAndroidBridge.UiHost() {
        @Override
        public Activity activity() {
            return MainActivity.this;
        }

        @Override
        public void launchSaveAs(Intent intent) {
            saveDocumentLauncher.launch(intent);
        }
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        resizeWebViewForIme();
        hardenInheritedJavascriptInterfaces();
        registerNativeBridge();
        startProxy();
        injectProxyBaseWhenReady();
        reloadAfterBridgeHardening();
    }

    private void resizeWebViewForIme() {
        // Android 15 edge-to-edge windows keep the WebView at full height while
        // older WebViews may not shrink their visual viewport for the IME.
        // Older Android versions already resize the app window for adjustResize.
        if (Build.VERSION.SDK_INT < 35) {
            return;
        }
        Bridge bridge = getBridge();
        WebView webView = bridge == null ? null : bridge.getWebView();
        if (webView == null || !(webView.getParent() instanceof View)) {
            return;
        }

        View container = (View) webView.getParent();
        int initialLeft = container.getPaddingLeft();
        int initialTop = container.getPaddingTop();
        int initialRight = container.getPaddingRight();
        int initialBottom = container.getPaddingBottom();
        ViewCompat.setOnApplyWindowInsetsListener(container, (view, insets) -> {
            int imeBottom = insets.isVisible(WindowInsetsCompat.Type.ime())
                    ? insets.getInsets(WindowInsetsCompat.Type.ime()).bottom : 0;
            view.setPadding(initialLeft, initialTop, initialRight, initialBottom + imeBottom);
            return insets;
        });
        ViewCompat.requestApplyInsets(container);
    }

    private void hardenInheritedJavascriptInterfaces() {
        Bridge bridge = getBridge();
        WebView webView = bridge == null ? null : bridge.getWebView();
        if (webView == null) {
            return;
        }

        // These disabled-by-default Capacitor helpers use a legacy JS interface
        // that is visible in every frame. OpenTavern does not use them.
        webView.removeJavascriptInterface("CapacitorCookiesAndroidInterface");
        webView.removeJavascriptInterface("CapacitorHttpAndroidInterface");

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            // Never retain Capacitor's all-frame legacy fallback on old WebViews.
            webView.removeJavascriptInterface("androidBridge");
            Log.w(TAG, "Legacy all-frame Capacitor bridge removed; native plugins disabled");
        }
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
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                Log.w(TAG, "Origin-scoped native bridge unavailable; native export disabled");
                return;
            }
            nativeBridge = OtAndroidBridge.get(this);
            nativeBridge.attach(exportHost);
            WebViewCompat.addWebMessageListener(
                    webView,
                    "OpenTavernNativeTransport",
                    Collections.singleton(APP_ORIGIN),
                    this::handleNativeBridgeMessage
            );
            Log.i(TAG, "Origin-scoped OpenTavernNative bridge registered for " + APP_ORIGIN);
        } catch (Exception e) {
            Log.e(TAG, "Failed to register OpenTavernNative: " + e.getMessage(), e);
        }
    }

    private void reloadAfterBridgeHardening() {
        Bridge bridge = getBridge();
        WebView webView = bridge == null ? null : bridge.getWebView();
        if (webView == null) {
            return;
        }
        // BridgeActivity starts navigation inside super.onCreate(). Load the app
        // URL once after interface hardening so the first interactive document
        // never finishes JS storage init on a half-hardened WebView.
        webView.post(() -> {
            webView.stopLoading();
            String url = bridge.getAppUrl();
            if (url == null || url.isEmpty()) {
                url = bridge.getLocalUrl();
            }
            if (url != null && (url.equals(APP_ORIGIN) || url.startsWith(APP_ORIGIN + "/"))) {
                webView.loadUrl(url);
                return;
            }
            webView.reload();
        });
    }

    private void handleNativeBridgeMessage(
            WebView view,
            WebMessageCompat message,
            Uri sourceOrigin,
            boolean isMainFrame,
            JavaScriptReplyProxy replyProxy
    ) {
        String requestId = "";
        try {
            JSONObject request = new JSONObject(message.getData());
            requestId = request.optString("id", "");
            if (!isMainFrame || !isTrustedAppOrigin(sourceOrigin)) {
                Log.w(TAG, "Rejected native bridge call outside the trusted main frame");
                postNativeBridgeResponse(replyProxy, requestId, false, null, "Native bridge request rejected");
                return;
            }
            if (nativeBridge == null) {
                postNativeBridgeResponse(replyProxy, requestId, false, null, "Native export bridge unavailable");
                return;
            }

            String action = request.optString("action", "");
            JSONArray args = request.optJSONArray("args");
            if (args == null) {
                args = new JSONArray();
            }

            boolean respondNow = true;
            Object result = JSONObject.NULL;
            final String replyId = requestId;
            OtAndroidBridge.Reply reply = exportResult ->
                    postNativeBridgeResponse(replyProxy, replyId, true, exportResult, null);
            // Export actions report business failures inside result ({success:false, code});
            // ok=false is reserved for the bridge call itself failing. File work runs off
            // the UI thread and replies later.
            switch (action) {
                case "getExportCapabilities":
                    result = nativeBridge.getExportCapabilities();
                    break;
                case "getExportStatus":
                    result = nativeBridge.getExportStatus(args.optString(0, ""));
                    break;
                case "beginStreamExport":
                    respondNow = false;
                    nativeBridge.beginStreamExport(args.optString(0, ""), args.optString(1, ""), reply);
                    break;
                case "finishStreamExport":
                    respondNow = false;
                    nativeBridge.finishStreamExport(args.optString(0, ""), args.opt(1), args.optJSONObject(2), reply);
                    break;
                case "beginExport":
                    respondNow = false;
                    nativeBridge.beginExport(args.optString(0, ""), args.optString(1, ""), args.opt(2), reply);
                    break;
                case "appendExportChunk":
                    respondNow = false;
                    nativeBridge.appendExportChunk(args.optString(0, ""), args.optString(1, ""), args.opt(2), reply);
                    break;
                case "finishExport":
                    respondNow = false;
                    nativeBridge.finishExport(args.optString(0, ""), args.optJSONObject(1), reply);
                    break;
                case "cancelExport":
                    respondNow = false;
                    nativeBridge.cancelExport(args.optString(0, ""), reply);
                    break;
                default:
                    throw new IllegalArgumentException("Unsupported native bridge action");
            }
            if (respondNow) {
                postNativeBridgeResponse(replyProxy, requestId, true, result, null);
            }
        } catch (Exception e) {
            Log.e(TAG, "Native bridge request failed", e);
            postNativeBridgeResponse(replyProxy, requestId, false, null, "Native bridge request failed");
        }
    }

    private boolean isTrustedAppOrigin(Uri sourceOrigin) {
        if (sourceOrigin == null) {
            return false;
        }
        if (!"https".equalsIgnoreCase(sourceOrigin.getScheme())) {
            return false;
        }
        if (!"localhost".equalsIgnoreCase(sourceOrigin.getHost())) {
            return false;
        }
        int port = sourceOrigin.getPort();
        return port == -1 || port == 443;
    }

    private void postNativeBridgeResponse(
            JavaScriptReplyProxy replyProxy,
            String requestId,
            boolean ok,
            Object result,
            String error
    ) {
        try {
            JSONObject response = new JSONObject();
            response.put("id", requestId == null ? "" : requestId);
            response.put("ok", ok);
            if (ok) {
                response.put("result", result == null ? JSONObject.NULL : result);
            } else {
                response.put("error", error == null ? "Native bridge request failed" : error);
            }
            replyProxy.postMessage(response.toString());
        } catch (Exception e) {
            Log.e(TAG, "Failed to send native bridge response", e);
        }
    }

    @Override
    public void onDestroy() {
        stopProxy();
        if (nativeBridge != null) {
            // Saves keep running in the export service; only this Activity's UI goes away.
            nativeBridge.detach(exportHost);
        }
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
