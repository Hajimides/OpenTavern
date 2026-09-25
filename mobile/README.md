# OpenTavern Android

This directory contains the Capacitor 7 Android wrapper for OpenTavern.

## Features

- Packages `index.html` + `icon.png` + **`cards/Hajimides/**/*.json`** (public card text data)
- **Offline UI deps**: bundles `vendor/tailwindcss.js` + `vendor/purify.min.js` (no CDN required for layout)
- **Card preview images are not packed by default** (~90MB saved); APK loads them from `https://opentavern.pages.dev`
- **Excludes** `cards/Contributors/**`
- **Local reverse proxy** on `http://127.0.0.1:8787` (App-only, not exposed externally)
- **Transparent auto-proxy**: users keep normal API URLs in settings; `fetch` / `XHR` are rewritten automatically
- **Native export bridge** (`OpenTavernNative`): WebView ignores `a[download]` for blob URLs; exports use chunked native save → Downloads + system share sheet

## Build

The build script locates JDK 21 or newer and the Android SDK automatically on Windows. Install Android SDK platform 35 and build tools 35.0.0 before building. The app supports Android 6.0 (API 23) or newer.

```powershell
npm run android:debug
npm run android:release
```

Optional build flags:

```powershell
# Shell-only: skip card JSON library entirely
$env:INCLUDE_HAJIMIDES_CARDS = '0'
npm run android:release

# Pack preview images into the APK (large; offline images without network)
$env:INCLUDE_CARD_IMAGES = '1'
npm run android:release
```

Release APK is copied to `mobile/dist/OpenTavern-<version>-release.apk`.

## Public card images (remote by default)

`ot-android-bootstrap.js` sets:

```text
window.__OT_CARD_ASSET_BASE__ = 'https://opentavern.pages.dev'
```

`index.html` rewrites catalog paths like `/cards/Hajimides/.../foo.png` to that host when rendering previews. Card **JSON** still loads from local Capacitor assets (`/cards/...json`) so import works offline; **images need network** (or set `INCLUDE_CARD_IMAGES=1` when building).

## Local reverse proxy (automatic)

Started by `MainActivity` on launch. The WebView loads `ot-android-bootstrap.js` which:

1. Sets `window.__OT_PROXY_BASE__` = `http://127.0.0.1:8787`
2. Sets `window.__OT_CARD_ASSET_BASE__` for remote public card images
3. Patches `window.fetch` and `XMLHttpRequest` so **cross-origin** `http(s)` requests go through:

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
