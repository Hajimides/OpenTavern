# OpenTavern Android

This directory contains the Capacitor 6 Android wrapper for OpenTavern.

## Features

- Packages `index.html` + `icon.png` + **`cards/Hajimides/**`** (public card images/JSON)
- **Excludes** `cards/Contributors/**`
- **Local reverse proxy** on `http://127.0.0.1:8787` (App-only, not exposed externally)
- **Transparent auto-proxy**: users keep normal API URLs in settings; `fetch` / `XHR` are rewritten automatically
- **Native export bridge** (`OpenTavernNative`): WebView ignores `a[download]` for blob URLs; exports use chunked native save → Downloads + system share sheet

## Build

The build script locates JDK 17 and the Android SDK automatically on Windows.

```powershell
npm run android:debug
npm run android:release
```

Optional: skip large card assets (shell-only, images will be missing):

```powershell
$env:INCLUDE_HAJIMIDES_CARDS = '0'
npm run android:release
```

Release APK is copied to `mobile/dist/OpenTavern-<version>-release.apk`.

## Local reverse proxy (automatic)

Started by `MainActivity` on launch. The WebView loads `ot-android-bootstrap.js` which:

1. Sets `window.__OT_PROXY_BASE__` = `http://127.0.0.1:8787`
2. Patches `window.fetch` and `XMLHttpRequest` so **cross-origin** `http(s)` requests go through:

```text
https://api.deepseek.com/v1/chat/completions
  →  http://127.0.0.1:8787/proxy/https/api.deepseek.com/v1/chat/completions
```

### What you type in settings

Use **normal** provider URLs — no manual `/proxy/` prefix:

| Use case | Endpoint in settings |
|----------|----------------------|
| DeepSeek | `https://api.deepseek.com` |
| OpenAI-compatible | `https://YOUR_HOST/v1` |
| LAN Ollama | `http://192.168.1.8:11434` |
| LAN ComfyUI | `http://192.168.1.8:8188` |
| TTS / Fish | your real provider or Worker URL |

### What is not rewritten

- Same-origin Capacitor assets (`https://localhost/...`, cards, `index.html`)
- Requests already targeting `127.0.0.1:8787` / `localhost:8787`
- `data:`, `blob:`, `file:`, etc.
- **WebSocket** (ComfyUI progress socket stays direct; HTTP history polling is still proxied)

### Proxy routes (native)

| Route | Purpose |
|-------|---------|
| `GET /health` | `{ ok, port, version }` |
| `ALL /proxy/{scheme}/{host}/{path}` | Generic reverse proxy |
| `POST /v1/audio/speech` | OpenAI-compatible TTS (optional explicit) |
| `POST /v1/tts` | Fish Audio TTS (optional explicit) |

## Signing

The release signing material is local-only:

- `keystore/opentavern-release.jks`
- `keystore.properties`

Both paths are ignored by Git. Keep a secure backup of both files. Losing the
keystore prevents future APK updates from being installed over an existing app.
