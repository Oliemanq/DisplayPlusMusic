import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWidgetServer } from '../self-hosted/server.mjs';

const widgetKey = 'A'.repeat(43);

function snapshot(title = 'Song', overrides = {}) {
    return {
        title,
        artist: 'Artist',
        progressSeconds: 49,
        durationSeconds: 256,
        isPlaying: true,
        albumArt: '',
        ...overrides,
    };
}

async function startServer(t, dataDir, now = Date.now) {
    const server = createWidgetServer({ dataDir, now });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    }));

    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return `http://127.0.0.1:${address.port}`;
}

async function createTestStore(t) {
    const dataDir = await mkdtemp(join(tmpdir(), 'displayplus-widget-'));
    t.after(() => rm(dataDir, { recursive: true, force: true }));
    return dataDir;
}

async function publish(origin, payload = snapshot(), key = widgetKey) {
    return fetch(`${origin}/v1/publish`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
    });
}

test('extrapolates progress between polls and sizes bars for both layouts', async t => {
    const dataDir = await createTestStore(t);
    let currentTime = 1_800_000_000_000;
    const origin = await startServer(t, dataDir, () => currentTime);

    assert.equal((await publish(origin)).status, 204);
    currentTime += 30_000;

    const read = await fetch(`${origin}/v1/widget?widgetKey=${widgetKey}`);
    assert.equal(read.status, 200);
    assert.equal(read.headers.get('cache-control'), 'no-store');
    const playing = await read.json();
    assert.equal(playing.title, 'Song');
    assert.equal(playing.artist, 'Artist');
    assert.equal(playing.elapsed, '1:19');
    assert.equal(playing.remaining, '-2:57');
    assert.ok(playing.progressExpanded.length > playing.progressCard.length);
    assert.equal('progressSeconds' in playing, false);

    assert.equal((await publish(origin, snapshot('Song', {
        progressSeconds: 79,
        isPlaying: false,
    }))).status, 204);
    currentTime += 60_000;

    const pausedRead = await fetch(`${origin}/v1/widget?widgetKey=${widgetKey}`);
    const paused = await pausedRead.json();
    assert.equal(paused.elapsed, '1:19');
    assert.ok(paused.progressCard.startsWith('|| ['));
});

test('rejects unauthorized and malformed publishes', async t => {
    const dataDir = await createTestStore(t);
    const origin = await startServer(t, dataDir);

    const unauthorized = await fetch(`${origin}/v1/publish`, {
        method: 'POST',
        body: JSON.stringify(snapshot()),
    });
    assert.equal(unauthorized.status, 401);

    const invalid = await publish(origin, { ...snapshot(), progressSeconds: '49' });
    assert.equal(invalid.status, 400);

    const invalidKey = await fetch(`${origin}/v1/widget?widgetKey=invalid`);
    assert.equal(invalidKey.status, 400);
});

test('isolates snapshots by key and expires stale data', async t => {
    const dataDir = await createTestStore(t);
    const origin = await startServer(t, dataDir);
    assert.equal((await publish(origin)).status, 204);

    const otherKey = 'B'.repeat(43);
    const missing = await fetch(`${origin}/v1/widget?widgetKey=${otherKey}`);
    assert.equal(missing.status, 404);

    const digest = createHash('sha256').update(widgetKey).digest('hex');
    const snapshotPath = join(dataDir, `${digest}.json`);
    const stored = JSON.parse(await readFile(snapshotPath, 'utf8'));
    stored.expiresAt = Date.now() - 1;
    await writeFile(snapshotPath, JSON.stringify(stored));

    const expired = await fetch(`${origin}/v1/widget?widgetKey=${widgetKey}`);
    assert.equal(expired.status, 404);
});

test('serves a health check for tunnel readiness', async t => {
    const dataDir = await createTestStore(t);
    const origin = await startServer(t, dataDir);
    const response = await fetch(`${origin}/healthz`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
});
