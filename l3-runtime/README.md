# OpenTavern L3 runtime origin

Deploy this directory as the root of a dedicated HTTPS origin. Do not serve it
from the OpenTavern application origin.

Before deployment, update `config.js` so `allowedParentOrigins` contains only
the exact OpenTavern application origins that may embed this broker. Keep the
provided response headers. The host application must set either:

Production broker (Cloudflare Pages project `opentavern-l3`, see `wrangler.toml`):

```html
<meta name="opentavern-l3-runtime" content="https://opentavern-l3.pages.dev/">
```

The main app `index.html` already includes that meta tag. Deploy this directory:

```bash
npx wrangler pages deploy . --project-name opentavern-l3
```

Keep `config.js` `allowedParentOrigins` aligned with the live OpenTavern origins.

or, before OpenTavern initializes:

```js
window.__OT_L3_RUNTIME_URL__ = 'https://runtime.example/';
```

The broker is intentionally not copied into the Android package. The outer
broker frame is a trusted product component on a separate origin. Imported card
code runs in a nested `sandbox="allow-scripts"` opaque-origin frame with
`connect-src 'none'`; its only network path is the quota-limited broker RPC.
