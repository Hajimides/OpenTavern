# OpenTavern L3 runtime origin

Deploy this directory as the root of a dedicated HTTPS origin. Do not serve it
from the OpenTavern application origin.

Before deployment, update `config.js` so `allowedParentOrigins` contains only
the exact OpenTavern application origins that may embed this broker. Keep the
provided response headers. The host application must set either:

```html
<meta name="opentavern-l3-runtime" content="https://runtime.example/">
```

or, before OpenTavern initializes:

```js
window.__OT_L3_RUNTIME_URL__ = 'https://runtime.example/';
```

The broker is intentionally not copied into the Android package. The outer
broker frame is a trusted product component on a separate origin. Imported card
code runs in a nested `sandbox="allow-scripts"` opaque-origin frame with
`connect-src 'none'`; its only network path is the quota-limited broker RPC.
