import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const layout = JSON.parse(await readFile(
    new URL('../public/widget/layout.json', import.meta.url),
    'utf8',
));
const manifest = JSON.parse(await readFile(
    new URL('../public/widget/manifest.json', import.meta.url),
    'utf8',
));

test('initial widget text stays within the 32-byte layout limit', () => {
    for (const view of Object.values(layout)) {
        for (const container of view.textObject) {
            assert.ok(
                Buffer.byteLength(container.content, 'utf8') <= 32,
                `${container.containerName} initial content exceeds 32 bytes`,
            );
        }
    }
});

test('binds the album field to an album text container', () => {
    assert.equal(manifest.data.responseMap.album, '$.album');
    assert.deepEqual(manifest.bindings.album, { from: 'data.album' });

    for (const view of Object.values(layout)) {
        const album = view.textObject.find(container => container.containerName === 'album');
        assert.ok(album);
    }

    const containerNames = new Set(Object.values(layout).flatMap(view => [
        ...view.textObject.map(container => container.containerName),
        ...view.imageObject.map(container => container.containerName),
    ]));
    for (const binding of Object.keys(manifest.bindings)) {
        assert.ok(containerNames.has(binding), `binding ${binding} has no layout container`);
    }
});
