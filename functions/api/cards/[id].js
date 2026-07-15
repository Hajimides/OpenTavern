// OpenTavern card detail API — EdgeOne Pages Functions version.
// Route: /api/cards/:id  (GET)
// Returns the manifest entry (incl. jsonUrl); the full card JSON is served
// as a static file at jsonUrl, which the app loads directly.

import manifest from '../../../cards.json' assert { type: 'json' };

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export function onRequestOptions() {
  return new Response(null, { headers: CORS_HEADERS });
}

export function onRequestGet(context) {
  const { params, request } = context;
  try {
    const id = parseInt(params.id);
    const card = manifest.find(c => c.id === id);
    if (!card) {
      return json({ success: false, error: 'Card not found' }, 404, CORS_HEADERS);
    }
    return json({ success: true, data: card }, 200, CORS_HEADERS);
  } catch (err) {
    return json({ success: false, error: err.message }, 500, CORS_HEADERS);
  }
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, headers || {}),
  });
}
