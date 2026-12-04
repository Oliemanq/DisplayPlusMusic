const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const TEXT_FIELDS = ['title', 'artist'];
const MAX_BODY_BYTES = 220 * 1024;
const MAX_ART_BASE64_LENGTH = 180 * 1024;
const encoder = new TextEncoder();

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
};

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            ...corsHeaders,
            'Cache-Control': 'no-store',
            'Content-Type': 'application/json; charset=utf-8',
        },
    });
}

function textBytes(value) {
    return encoder.encode(value).byteLength;
}

function normalizeSnapshot(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

    const snapshot = {};
    for (const field of TEXT_FIELDS) {
        if (typeof value[field] !== 'string' || textBytes(value[field]) > 512) return null;
        snapshot[field] = value[field];
    }

    if (typeof value.albumArt !== 'string' || value.albumArt.length > MAX_ART_BASE64_LENGTH) return null;
    if (value.albumArt && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.albumArt)) {
        return null;
    }
    snapshot.albumArt = value.albumArt;
    return snapshot;
}

function validKey(value) {
    return typeof value === 'string' && KEY_PATTERN.test(value);
}

async function handleWidgetRequest(request, env, url) {
    const key = url.searchParams.get('widgetKey');
    if (!validKey(key)) return jsonResponse({ error: 'Invalid widget key' }, 400);
    if (!env.WIDGET_DATA) return jsonResponse({ error: 'Widget storage is unavailable' }, 503);

    const stored = await env.WIDGET_DATA.get(`widget:${key}`, { cacheTtl: 30 });
    if (!stored) return jsonResponse({ error: 'No playback data has been published yet' }, 404);
    return new Response(stored, {
        headers: {
            ...corsHeaders,
            'Cache-Control': 'no-store',
            'Content-Type': 'application/json; charset=utf-8',
        },
    });
}

async function handlePublishRequest(request, env) {
    const authorization = request.headers.get('Authorization') ?? '';
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization);
    if (!match) return jsonResponse({ error: 'Missing or invalid authorization' }, 401);
    if (!env.WIDGET_DATA) return jsonResponse({ error: 'Widget storage is unavailable' }, 503);

    const body = await request.text();
    if (textBytes(body) > MAX_BODY_BYTES) return jsonResponse({ error: 'Payload is too large' }, 413);

    let parsed;
    try {
        parsed = JSON.parse(body);
    } catch {
        return jsonResponse({ error: 'Request body must be valid JSON' }, 400);
    }

    const snapshot = normalizeSnapshot(parsed);
    if (!snapshot) return jsonResponse({ error: 'Invalid playback snapshot' }, 400);

    await env.WIDGET_DATA.put(`widget:${match[1]}`, JSON.stringify(snapshot), {
        expirationTtl: 86_400,
    });
    return new Response(null, { status: 204, headers: corsHeaders });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: corsHeaders });
        }
        if (request.method === 'GET' && url.pathname === '/v1/widget') {
            return handleWidgetRequest(request, env, url);
        }
        if (request.method === 'POST' && url.pathname === '/v1/publish') {
            return handlePublishRequest(request, env);
        }

        return jsonResponse({ error: 'Not found' }, 404);
    },
};
