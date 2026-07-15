// EdgeOne Pages Functions — Fish Audio TTS proxy.
// Route: /v1/tts  (POST)
// Replaces the Cloudflare Worker worker.js (export default { fetch } is not supported on EdgeOne).

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, model, X-OpenAI-Key, X-Fish-Key, X-Fish-Model',
  'Access-Control-Max-Age': '86400',
};

export function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  const { request } = context;

  try {
    const fishKey = request.headers.get('X-Fish-Key') || getBearerToken(request);
    const fishModel = request.headers.get('X-Fish-Model') || request.headers.get('model') || 's2.1-pro-free';

    if (!fishKey) {
      return jsonResponse({ error: 'Missing API key. Send X-Fish-Key or Authorization: Bearer <key>.' }, 401);
    }

    const body = await request.json();
    const response = await fetch('https://api.fish.audio/v1/tts', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${fishKey}`,
        'Content-Type': 'application/json',
        'model': fishModel,
      },
      body: JSON.stringify(body),
    });

    return proxyAudioResponse(response);
  } catch (err) {
    return jsonResponse({
      error: err && err.message ? err.message : 'Internal Server Error',
    }, 500);
  }
}

async function proxyAudioResponse(response) {
  if (!response.ok) {
    const errorText = await response.text();
    return new Response(errorText, {
      status: response.status,
      headers: withCors({
        'Content-Type': response.headers.get('Content-Type') || 'text/plain; charset=utf-8',
      }),
    });
  }

  return new Response(response.body, {
    status: response.status,
    headers: withCors({
      'Content-Type': response.headers.get('Content-Type') || 'audio/mpeg',
    }),
  });
}

function getBearerToken(request) {
  const value = request.headers.get('Authorization') || '';
  const match = value.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function jsonResponse(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: withCors({ 'Content-Type': 'application/json; charset=utf-8' }),
  });
}

function withCors(headers) {
  return Object.assign({}, CORS_HEADERS, headers || {});
}
