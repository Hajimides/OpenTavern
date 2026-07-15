// OpenTavern card list API — EdgeOne Pages Functions version.
// EdgeOne has no D1, so card data is bundled from the static cards.json
// manifest (generated from the cards/ folder at build time). Full card JSON
// lives in the static /cards/*.json files, which the app loads directly.

import manifest from '../../cards.json' assert { type: 'json' };

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export function onRequestOptions() {
  return new Response(null, { headers: CORS_HEADERS });
}

export function onRequestGet(context) {
  const { request } = context;
  const url = new URL(request.url);

  try {
    const search = (url.searchParams.get('search') || '').toLowerCase();
    const tags = (url.searchParams.get('tags') || '').split(',').map(t => t.trim()).filter(Boolean);
    const limit = parseInt(url.searchParams.get('limit') || '30');

    let results = manifest;

    if (search) {
      results = results.filter(c =>
        c.name.toLowerCase().includes(search) ||
        (c.short_description || '').toLowerCase().includes(search)
      );
    }
    if (tags.length) {
      results = results.filter(c => tags.every(t => (c.tags || []).includes(t)));
    }

    results = results
      .sort((a, b) => (b.download_count || 0) - (a.download_count || 0))
      .slice(0, limit);

    return json({ success: true, data: results }, 200, CORS_HEADERS);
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
