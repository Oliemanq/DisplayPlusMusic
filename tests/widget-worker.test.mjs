import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker/index.mjs';

const widgetKey = 'A'.repeat(43);

function createEnv() {
    const values = new Map();
    return {
        values,
        WIDGET_DATA: {
            async get(key) {
                return values.get(key) ?? null;
            },
            async put(key, value) {
                values.set(key, value);
            },
        },
    };
}

function snapshot(title = 'Song') {
    return {
        title,
        artist: 'Artist',
        albumArt: '',
    };
}

test('publishes and reads playback data for the matching widget key', async () => {
    const env = createEnv();
    const publish = await worker.fetch(new Request('https://worker.test/v1/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${widgetKey}` },
        body: JSON.stringify(snapshot()),
    }), env);

    assert.equal(publish.status, 204);

    const read = await worker.fetch(new Request(`https://worker.test/v1/widget?widgetKey=${widgetKey}`), env);
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), snapshot());
    assert.equal(read.headers.get('Cache-Control'), 'no-store');
});

test('does not return timing fields in widget snapshots', async () => {
    const env = createEnv();
    await worker.fetch(new Request('https://worker.test/v1/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${widgetKey}` },
        body: JSON.stringify({
            ...snapshot(),
            progress: '[---|____]',
            elapsed: '0:49',
            remaining: '-3:27',
        }),
    }), env);

    const read = await worker.fetch(new Request(`https://worker.test/v1/widget?widgetKey=${widgetKey}`), env);
    assert.deepEqual(await read.json(), snapshot());
});

test('does not expose another widget key snapshot', async () => {
    const env = createEnv();
    await worker.fetch(new Request('https://worker.test/v1/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${widgetKey}` },
        body: JSON.stringify(snapshot()),
    }), env);

    const read = await worker.fetch(new Request(`https://worker.test/v1/widget?widgetKey=${'B'.repeat(43)}`), env);
    assert.equal(read.status, 404);
});

test('rejects unauthorized and malformed playback publishes', async () => {
    const env = createEnv();
    const unauthorized = await worker.fetch(new Request('https://worker.test/v1/publish', {
        method: 'POST',
        body: JSON.stringify(snapshot()),
    }), env);
    assert.equal(unauthorized.status, 401);

    const invalid = await worker.fetch(new Request('https://worker.test/v1/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${widgetKey}` },
        body: JSON.stringify({ ...snapshot(), title: 9 }),
    }), env);
    assert.equal(invalid.status, 400);
});
