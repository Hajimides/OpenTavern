/* OpenTavern Android bootstrap
 * - Exposes local reverse proxy base
 * - Transparent fetch/XHR rewrite so users keep normal API URLs
 * - Remote base for public card preview images (not packed into APK by default)
 */
(function () {
  'use strict';

  var PROXY_HOST = '127.0.0.1';
  var PROXY_PORT = '8787';
  var PROXY_BASE = 'http://' + PROXY_HOST + ':' + PROXY_PORT;
  // Public card PNG/JPG stay on the website so the APK stays small.
  // JSON is still packaged locally under /cards/ for offline import.
  var CARD_ASSET_BASE = 'https://opentavern.pages.dev';

  window.__OT_PROXY_BASE__ = PROXY_BASE;
  window.__OT_IS_ANDROID_SHELL__ = true;
  window.__OT_PROXY_AUTO__ = true;
  window.__OT_CARD_ASSET_BASE__ = CARD_ASSET_BASE;
  window.__OT_L1_VENDOR_BASE__ = './vendor/';
  window.__OT_L2_LEXER_URL__ = './vendor/es-module-lexer.js';

  function installNativeBridge() {
    var transport = window.OpenTavernNativeTransport;
    if (!transport || typeof transport.postMessage !== 'function') return;

    var sequence = 0;
    var pending = Object.create(null);

    // finishExport only starts the save; its result is followed with getExportStatus,
    // so no call has to outlast a save-as picker left open.
    function timeoutMsForAction(action) {
      if (action === 'appendExportChunk' || action === 'finishExport' || action === 'finishStreamExport') return 60 * 1000;
      return 30 * 1000;
    }

    transport.onmessage = function (event) {
      var response;
      try {
        response = JSON.parse(String(event && event.data || ''));
      } catch (e) {
        return;
      }
      var request = response && pending[response.id];
      if (!request) return;
      delete pending[response.id];
      clearTimeout(request.timer);
      if (response.ok === false) request.reject(bridgeError('BRIDGE_REJECTED', request.action, response.error || 'Native bridge request failed'));
      else request.resolve(response.result);
    };

    // Transport failures carry a code so callers can tell them from export results.
    function bridgeError(code, action, message) {
      var error = new Error(message);
      error.code = code;
      error.action = action;
      return error;
    }

    function call(action, args) {
      return new Promise(function (resolve, reject) {
        var id = 'ot-native-' + (++sequence);
        var timer = setTimeout(function () {
          delete pending[id];
          reject(bridgeError('BRIDGE_TIMEOUT', action,
            (action === 'finishExport' || action === 'finishStreamExport') ? 'Native bridge timeout while saving' : 'Native bridge timeout'));
        }, timeoutMsForAction(action));
        pending[id] = { resolve: resolve, reject: reject, timer: timer, action: action };
        try {
          transport.postMessage(JSON.stringify({ id: id, action: action, args: args || [] }));
        } catch (e) {
          clearTimeout(timer);
          delete pending[id];
          reject(e);
        }
      });
    }

    window.OpenTavernNative = Object.freeze({
      getExportCapabilities: function () { return call('getExportCapabilities', []); },
      beginStreamExport: function (filename, mimeType) { return call('beginStreamExport', [filename, mimeType]); },
      finishStreamExport: function (exportId, finalBytes, fallbackText) { return call('finishStreamExport', [exportId, finalBytes, fallbackText || null]); },
      beginExport: function (filename, mimeType, expectedBytes) { return call('beginExport', [filename, mimeType, expectedBytes]); },
      appendExportChunk: function (exportId, chunk, offset) { return call('appendExportChunk', [exportId, chunk, offset]); },
      finishExport: function (exportId, fallbackText) { return call('finishExport', [exportId, fallbackText || null]); },
      getExportStatus: function (exportId) { return call('getExportStatus', [exportId]); },
      cancelExport: function (exportId) { return call('cancelExport', [exportId]); }
    });
  }

  installNativeBridge();

  try {
    localStorage.setItem('ot_proxy_base', PROXY_BASE);
    localStorage.setItem('ot_proxy_auto', '1');
    localStorage.setItem('ot_card_asset_base', CARD_ASSET_BASE);
  } catch (e) {}

  function isAlreadyProxyUrl(urlObj) {
    var host = urlObj.hostname;
    var port = urlObj.port || (urlObj.protocol === 'https:' ? '443' : '80');
    if (host !== PROXY_HOST && host !== 'localhost') return false;
    return port === PROXY_PORT;
  }

  /**
   * Rewrite absolute http(s) cross-origin URLs through the local reverse proxy.
   * Relative URLs and same-origin Capacitor assets stay untouched.
   */
  function rewriteUrl(raw) {
    if (raw == null) return raw;
    var input = String(raw);
    if (!input || input.charAt(0) === '#' || input.charAt(0) === '?') return input;

    // data:, blob:, javascript:, etc.
    var lower = input.slice(0, 16).toLowerCase();
    if (
      lower.indexOf('data:') === 0 ||
      lower.indexOf('blob:') === 0 ||
      lower.indexOf('javascript:') === 0 ||
      lower.indexOf('about:') === 0 ||
      lower.indexOf('capacitor:') === 0 ||
      lower.indexOf('file:') === 0
    ) {
      return input;
    }

    var urlObj;
    try {
      urlObj = new URL(input, location.href);
    } catch (e) {
      return input;
    }

    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      return input;
    }

    // Already targeting the local proxy (manual or previous rewrite)
    if (isAlreadyProxyUrl(urlObj)) {
      return input;
    }

    // Same-origin (Capacitor serves app at https://localhost) — cards, assets, etc.
    try {
      if (urlObj.origin === location.origin) {
        return input;
      }
    } catch (e2) {}

    // Build: http://127.0.0.1:8787/proxy/{scheme}/{host}{path}{search}{hash}
    var scheme = urlObj.protocol.replace(':', '');
    var proxied =
      PROXY_BASE +
      '/proxy/' +
      scheme +
      '/' +
      urlObj.host +
      urlObj.pathname +
      urlObj.search +
      urlObj.hash;

    return proxied;
  }

  window.__OT_REWRITE_URL__ = rewriteUrl;

  // ---- fetch ----
  if (typeof window.fetch === 'function') {
    var originalFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      try {
        if (typeof Request !== 'undefined' && input instanceof Request) {
          var rewritten = rewriteUrl(input.url);
          if (rewritten !== input.url) {
            input = new Request(rewritten, input);
          }
        } else if (typeof input === 'string' || (input && typeof input.href === 'string')) {
          // URL object or string
          var asString = typeof input === 'string' ? input : String(input);
          input = rewriteUrl(asString);
        }
      } catch (err) {
        console.warn('[OpenTavern Android] fetch rewrite failed:', err);
      }
      return originalFetch(input, init);
    };
  }

  // ---- XMLHttpRequest ----
  if (typeof XMLHttpRequest !== 'undefined') {
    var originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      try {
        if (typeof url === 'string') {
          args[1] = rewriteUrl(url);
        }
      } catch (err) {
        console.warn('[OpenTavern Android] XHR rewrite failed:', err);
      }
      return originalOpen.apply(this, args);
    };
  }

  // WebSocket stays direct (ComfyUI progress WS). HTTP polling for Comfy still uses fetch → proxy.
  // If WS is blocked on a device, Comfy already falls back to history polling.

  console.info('[OpenTavern Android] Transparent reverse proxy enabled:', PROXY_BASE);
  console.info('[OpenTavern Android] Card preview images base:', CARD_ASSET_BASE);
  console.info('[OpenTavern Android] Keep normal URLs in settings (e.g. https://api.deepseek.com).');
  console.info('[OpenTavern Android] Health:', PROXY_BASE + '/health');
})();
