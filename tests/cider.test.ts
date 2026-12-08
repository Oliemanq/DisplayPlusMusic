import assert from 'assert';
import ciderModel, { formatCiderArtworkUrl, normalizeCiderBaseUrl } from '../src/model/ciderModel';
import { fetchLyrics, lyricsFromTtml } from '../src/model/lyricsModel';
import { Lyrics } from '../src/capabilities/lyrics';
import spotifyPresenter from '../src/presenter/spotifyPresenter';
import viewPresenter from '../src/presenter/viewPresenter';
import { storage } from '../src/utils/storage';

type MockElement = {
    id: string;
    value: string;
    textContent: string | null;
    hidden: boolean;
    disabled: boolean;
    focused: boolean;
    style: { display: string };
    attributes: Record<string, string>;
    listeners: Record<string, Array<(event: any) => void>>;
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
    removeAttribute(name: string): void;
    addEventListener(type: string, listener: (event: any) => void): void;
    focus(): void;
};

function createMockElement(id: string, value = ''): MockElement {
    return {
        id,
        value,
        textContent: '',
        hidden: false,
        disabled: false,
        focused: false,
        style: { display: '' },
        attributes: {},
        listeners: {},
        setAttribute(name: string, val: string) {
            this.attributes[name] = val;
        },
        getAttribute(name: string) {
            return this.attributes[name] ?? null;
        },
        removeAttribute(name: string) {
            delete this.attributes[name];
        },
        addEventListener(type: string, listener: (event: any) => void) {
            if (!this.listeners[type]) {
                this.listeners[type] = [];
            }
            this.listeners[type].push(listener);
        },
        focus() {
            this.focused = true;
        },
    };
}

async function runTests() {
    console.log('Starting Cider Tests...\n');

    const originalFetch = global.fetch;
    const originalDocument = (global as any).document;
    const originalWindow = (global as any).window;
    const originalPerformanceNow = performance.now.bind(performance);
    const originalStorageGetItem = storage.getItem;
    const originalStorageSetItem = storage.setItem;
    const originalSource = spotifyPresenter.getActiveSource();

    try {
        // 1. Artwork URL & base URL normalization helpers
        assert.strictEqual(
            formatCiderArtworkUrl('https://is1-ssl.mzstatic.com/image/thumb/art/{w}x{h}bb.jpg', 300),
            'https://is1-ssl.mzstatic.com/image/thumb/art/300x300bb.jpg',
        );
        assert.strictEqual(normalizeCiderBaseUrl('192.168.1.10'), 'http://192.168.1.10:10767');
        assert.strictEqual(normalizeCiderBaseUrl('192.168.1.10:10767'), 'http://192.168.1.10:10767');
        assert.strictEqual(normalizeCiderBaseUrl('archhyprland.tail123.ts.net'), 'https://archhyprland.tail123.ts.net');
        assert.strictEqual(normalizeCiderBaseUrl('https://archhyprland.tail123.ts.net/api/v1/playback/active'), 'https://archhyprland.tail123.ts.net');

        // 2. Validation: missing URL & invalid schemes
        {
            const missing = await ciderModel.validateCredentials('', '');
            assert.strictEqual(missing.ok, false);
            if (!missing.ok) assert.strictEqual(missing.invalidField, 'url');

            const badHost = await ciderModel.validateCredentials('http://', '');
            assert.strictEqual(badHost.ok, false);
            if (!badHost.ok) assert.strictEqual(badHost.invalidField, 'url');

            const ftpScheme = await ciderModel.validateCredentials('ftp://192.168.1.10:10767', '');
            assert.strictEqual(ftpScheme.ok, false);
            if (!ftpScheme.ok) assert.strictEqual(ftpScheme.invalidField, 'url');
        }

        // 3. Validation: 401/403 maps to invalid token
        global.fetch = (async () => ({
            ok: false,
            status: 403,
            json: async () => ({ error: 'Unauthorized' }),
        }) as Response) as typeof fetch;
        {
            const res = await ciderModel.validateCredentials('http://192.168.1.10:10767/', 'bad-token');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'token');
        }

        // 4. Validation: 404 on both v1 and v2 maps to url
        global.fetch = (async () => ({
            ok: false,
            status: 404,
            json: async () => null,
        }) as Response) as typeof fetch;
        {
            const res = await ciderModel.validateCredentials('http://192.168.1.10:10767', '');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'url');
        }

        // 5. Validation: timeout & network error
        global.fetch = (async () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            throw err;
        }) as typeof fetch;
        {
            const res = await ciderModel.validateCredentials('http://192.168.1.10:10767', '');
            assert.strictEqual(res.ok, false);
            if (!res.ok) {
                assert.strictEqual(res.invalidField, 'url');
                assert.ok(res.error.toLowerCase().includes('timed out'));
            }
        }

        global.fetch = (async () => {
            throw new TypeError('Failed to fetch');
        }) as typeof fetch;
        {
            const res = await ciderModel.validateCredentials('http://192.168.1.10:10767', '');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'url');
        }

        // 6. Validation: v1 success sends apptoken header and normalizes URL
        global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(input.toString());
            assert.strictEqual(url.pathname, '/api/v1/playback/now-playing');
            const headers = init?.headers as Record<string, string>;
            assert.strictEqual(headers.apptoken, 'my-cider-token');
            return {
                ok: true,
                status: 200,
                json: async () => ({ status: 'ok', info: null }),
            } as Response;
        }) as typeof fetch;
        {
            const res = await ciderModel.validateCredentials('  http://192.168.1.10:10767///  ', 'my-cider-token');
            assert.deepStrictEqual(res, {
                ok: true,
                normalizedBaseUrl: 'http://192.168.1.10:10767',
            });

            const strippedRes = await ciderModel.validateCredentials('https://mac.tail.ts.net/api/v1/playback/active', 'my-cider-token');
            assert.deepStrictEqual(strippedRes, {
                ok: true,
                normalizedBaseUrl: 'https://mac.tail.ts.net',
            });
        }

        // 7. Validation: v2 fallback when v1 returns 404
        global.fetch = (async (input: string | URL | Request) => {
            const url = new URL(input.toString());
            if (url.pathname === '/api/v1/playback/now-playing') {
                return { ok: false, status: 404, json: async () => null } as Response;
            }
            assert.strictEqual(url.pathname, '/api/v2/playback');
            return {
                ok: true,
                status: 200,
                json: async () => ({ data: { state: 'paused', nowPlaying: null } }),
            } as Response;
        }) as typeof fetch;
        {
            const res = await ciderModel.validateCredentials('http://localhost:10767', '');
            assert.deepStrictEqual(res, {
                ok: true,
                normalizedBaseUrl: 'http://localhost:10767',
            });
        }

        // 8. ViewPresenter.saveAndAuthorize with Cider
        const elements: Record<string, MockElement> = {
            'music-source': createMockElement('music-source', 'cider'),
            'cider-base-url': createMockElement('cider-base-url', 'http://192.168.1.10:10767/'),
            'cider-api-token': createMockElement('cider-api-token', 'bad-token'),
            'auth-error': createMockElement('auth-error', ''),
            'save-auth': createMockElement('save-auth', ''),
            'spotify-auth-popup': createMockElement('spotify-auth-popup', ''),
        };
        elements['auth-error'].hidden = true;
        elements['save-auth'].textContent = 'Save Settings';

        let reloadCount = 0;
        const stored: Record<string, string> = {};
        (global as any).document = {
            getElementById: (id: string) => elements[id] ?? null,
        };
        (global as any).window = {
            location: {
                reload: () => {
                    reloadCount += 1;
                },
            },
        };
        storage.setItem = async (key: string, value: string) => {
            stored[key] = value;
        };
        storage.getItem = async (key: string) => stored[key] ?? null;

        global.fetch = (async () => ({
            ok: false,
            status: 401,
            json: async () => ({ error: 'Invalid token' }),
        }) as Response) as typeof fetch;

        await viewPresenter.saveAndAuthorize();
        assert.deepStrictEqual(stored, {}, 'Nothing should be persisted when Cider auth fails');
        assert.strictEqual(reloadCount, 0);
        assert.strictEqual(elements['auth-error'].hidden, false);
        assert.strictEqual(elements['cider-api-token'].getAttribute('aria-invalid'), 'true');
        assert.strictEqual(elements['cider-base-url'].getAttribute('aria-invalid'), 'false');

        elements['cider-api-token'].value = 'valid-token';
        global.fetch = (async () => ({
            ok: true,
            status: 200,
            json: async () => ({ status: 'ok', info: {} }),
        }) as Response) as typeof fetch;

        await viewPresenter.saveAndAuthorize();
        assert.deepStrictEqual(stored, {
            music_source: 'cider',
            cider_base_url: 'http://192.168.1.10:10767',
            cider_api_token: 'valid-token',
        });
        assert.strictEqual(reloadCount, 1);

        // 9. Cider playback polling, queue pre-fetch, and controls
        await ciderModel.init();
        const controlCalls: string[] = [];
        global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(input.toString());
            const headers = init?.headers as Record<string, string>;
            assert.strictEqual(headers.apptoken, 'valid-token');

            if (url.pathname === '/api/v1/playback/now-playing') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        status: 'ok',
                        info: {
                            name: 'Midnight City',
                            artistName: 'M83',
                            albumName: "Hurry Up, We're Dreaming",
                            durationInMillis: 243000,
                            currentPlaybackTime: 42.5,
                            playParams: { id: 'i.lib123', catalogId: '1440857781', kind: 'song' },
                        },
                    }),
                } as Response;
            }
            if (url.pathname === '/api/v1/playback/is-playing') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ status: 'ok', is_playing: true }),
                } as Response;
            }
            if (url.pathname === '/api/v1/playback/queue') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        data: [
                            {
                                id: 'i.lib123',
                                state: { isCurrent: true },
                                attributes: {
                                    name: 'Midnight City',
                                    artistName: 'M83',
                                    albumName: "Hurry Up, We're Dreaming",
                                    playParams: { catalogId: '1440857781' },
                                },
                            },
                            {
                                id: 'i.lib456',
                                state: { isCurrent: false },
                                attributes: {
                                    name: 'Wait',
                                    artistName: 'M83',
                                    albumName: "Hurry Up, We're Dreaming",
                                    durationInMillis: 343000,
                                    playParams: { catalogId: '1440857789' },
                                },
                            },
                        ],
                    }),
                } as Response;
            }
            if (url.pathname.startsWith('/api/v1/playback/')) {
                assert.strictEqual(init?.method, 'POST');
                controlCalls.push(url.pathname);
                return { ok: true, status: 200, json: async () => ({ status: 'ok' }) } as Response;
            }
            return { ok: false, status: 404, json: async () => null } as Response;
        }) as typeof fetch;

        const current = await ciderModel.fetchCurrentTrack();
        assert.strictEqual(current.title, 'Midnight City');
        assert.strictEqual(current.artist, 'M83');
        assert.strictEqual(current.album, "Hurry Up, We're Dreaming");
        assert.strictEqual(current.songID, '1440857781');
        assert.strictEqual(current.durationSeconds, 243);
        assert.strictEqual(current.progressSeconds, 42.5);
        assert.strictEqual(current.isPlaying, true);
        assert.strictEqual(ciderModel.supportsControl(), true);

        const next = await ciderModel.fetchNextTrack();
        assert.ok(next);
        assert.strictEqual(next.title, 'Wait');
        assert.strictEqual(next.songID, '1440857789');

        await ciderModel.song_Pause();
        assert.strictEqual(ciderModel.currentSong.isPlaying, false);
        await ciderModel.song_Play();
        assert.strictEqual(ciderModel.currentSong.isPlaying, true);
        await ciderModel.song_Forward();
        await ciderModel.song_Back();
        assert.deepStrictEqual(controlCalls, [
            '/api/v1/playback/pause',
            '/api/v1/playback/play',
            '/api/v1/playback/next',
            '/api/v1/playback/previous',
        ]);

        // 10. TTML parsing (word-level + line-level) and Cider server lyrics fetch
        const ttmlXml = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word">
  <body>
    <div>
      <p begin="00:12.450" end="00:15.800">
        <span begin="00:12.450" end="00:13.200">Midnight</span>
        <span begin="00:13.200" end="00:15.800">rain</span>
      </p>
      <p begin="00:16.100" end="00:18.000">Pure line synced &amp; clear</p>
    </div>
  </body>
</tt>`;
        const parsedTtml = lyricsFromTtml(ttmlXml);
        assert.ok(parsedTtml.syncedLyrics);
        const parsedLines = Lyrics.parseLines(parsedTtml.syncedLyrics);
        assert.strictEqual(parsedLines.length, 3); // intro filler because > 5s + 2 lyric lines
        assert.strictEqual(parsedLines[1].text, 'Midnight rain');
        assert.deepStrictEqual(parsedLines[1].words?.map(w => w.text), ['Midnight', ' rain']);
        assert.strictEqual(parsedLines[2].text, 'Pure line synced & clear');
        assert.strictEqual(parsedLines[2].words, undefined);

        Object.assign(spotifyPresenter, { activeSource: 'cider' });
        global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(input.toString());
            assert.strictEqual(url.pathname, '/api/v1/amapi/run-v3');
            const body = JSON.parse(String(init?.body));
            if (body.path === '/v1/me/storefront') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ data: [{ id: 'us' }] }),
                } as Response;
            }
            assert.strictEqual(body.path, '/v1/catalog/us/songs/1440857781/syllable-lyrics');
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    data: [{ attributes: { ttml: ttmlXml } }],
                }),
            } as Response;
        }) as typeof fetch;

        const ciderLyrics = await fetchLyrics(current);
        assert.strictEqual(ciderLyrics.source, 'Cider');
        assert.ok(ciderLyrics.syncedLyrics?.includes('Midnight'));

        // 11. Album fallback via AMAPI catalog lookup when now-playing omits albumName
        global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(input.toString());
            if (url.pathname === '/api/v1/playback/now-playing') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        status: 'ok',
                        info: {
                            name: 'Track Without Album',
                            artistName: 'Some Artist',
                            durationInMillis: 180000,
                            currentPlaybackTime: 10,
                            playParams: { catalogId: '999888777' },
                        },
                    }),
                } as Response;
            }
            if (url.pathname === '/api/v1/playback/is-playing') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ status: 'ok', is_playing: true }),
                } as Response;
            }
            if (url.pathname === '/api/v1/amapi/run-v3') {
                const body = JSON.parse(String(init?.body));
                assert.strictEqual(body.path, '/v1/catalog/us/songs/999888777');
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        data: [{ attributes: { albumName: 'Resolved Catalog Album' } }],
                    }),
                } as Response;
            }
            return { ok: false, status: 404, json: async () => null } as Response;
        }) as typeof fetch;

        const noAlbumTrack = await ciderModel.fetchCurrentTrack();
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.strictEqual(noAlbumTrack.album, 'Resolved Catalog Album');
        const sameTrackAgain = await ciderModel.fetchCurrentTrack();
        assert.strictEqual(sameTrackAgain.album, 'Resolved Catalog Album');

        // 10c. Queue fallback for library/local track omitting albumName in now-playing
        global.fetch = (async (input: string | URL | Request) => {
            const url = new URL(input.toString());
            if (url.pathname === '/api/v1/playback/now-playing') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        status: 'ok',
                        info: {
                            name: 'Queue Album Track',
                            artistName: 'Queue Artist',
                            durationInMillis: 150000,
                            currentPlaybackTime: 5,
                            songId: 'i.queueOnly1',
                        },
                    }),
                } as Response;
            }
            if (url.pathname === '/api/v1/playback/is-playing') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ status: 'ok', is_playing: true }),
                } as Response;
            }
            if (url.pathname === '/api/v1/playback/queue') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        data: [
                            {
                                id: 'i.queueOnly1',
                                state: { isCurrent: true },
                                attributes: {
                                    name: 'Queue Album Track',
                                    artistName: 'Queue Artist',
                                    albumName: 'Resolved Queue Album',
                                },
                            },
                        ],
                    }),
                } as Response;
            }
            return { ok: false, status: 404, json: async () => null } as Response;
        }) as typeof fetch;

        const queueAlbumTrack = await ciderModel.fetchCurrentTrack();
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.strictEqual(queueAlbumTrack.album, 'Resolved Queue Album');

        // Toggle cider_use_server_lyrics to 'false' falls back to Lrcmux
        stored.cider_use_server_lyrics = 'false';
        let calledLrcmux = false;
        global.fetch = (async (input: string | URL | Request) => {
            const url = new URL(input.toString());
            assert.strictEqual(url.hostname, 'api.lrcmux.dev');
            calledLrcmux = true;
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    meta: { level: 'line' },
                    lines: [{ start: 1000, text: 'Fallback line' }],
                }),
            } as Response;
        }) as typeof fetch;

        const fallbackLyrics = await fetchLyrics(current);
        assert.strictEqual(calledLrcmux, true);
        assert.strictEqual(fallbackLyrics.source, 'Lrcmux');

        // 11. Progress interpolation: quantized/stepped Cider ticks never skip backwards
        {
            let mockNowMs = 10_000;
            performance.now = () => mockNowMs;

            await ciderModel.init();

            let reportedTime = 10.0;
            let isPlayingStatus: 'ok' | 'fail' = 'ok';
            global.fetch = (async (input: string | URL | Request) => {
                const url = new URL(input.toString());
                if (url.pathname === '/api/v1/playback/now-playing') {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            status: 'ok',
                            info: {
                                name: 'Smooth Song',
                                artistName: 'Tester',
                                albumName: 'Test Album',
                                durationInMillis: 180000,
                                currentPlaybackTime: reportedTime,
                                playParams: { catalogId: 'smooth-1' },
                            },
                        }),
                    } as Response;
                }
                if (url.pathname === '/api/v1/playback/is-playing') {
                    if (isPlayingStatus === 'fail') {
                        return { ok: false, status: 500, json: async () => null } as Response;
                    }
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({ status: 'ok', is_playing: true }),
                    } as Response;
                }
                return { ok: false, status: 404, json: async () => null } as Response;
            }) as typeof fetch;

            // 11a. 1-second quantized ticks polled every 500ms must advance monotonically
            const quantizedTicks = [10.0, 10.0, 11.0, 11.0, 12.0];
            const observed: number[] = [];
            for (const serverVal of quantizedTicks) {
                reportedTime = serverVal;
                const s = await ciderModel.fetchCurrentTrack();
                observed.push(s.progressSeconds);
                mockNowMs += 500;
            }
            for (let i = 1; i < observed.length; i++) {
                assert.ok(
                    observed[i] > observed[i - 1],
                    `Expected monotonic progress across quantized ticks, got ${observed[i - 1]} -> ${observed[i]}`,
                );
            }
            assert.strictEqual(observed[0], 10.0);
            assert.strictEqual(observed[1], 10.5);
            assert.strictEqual(observed[2], 11.0);
            assert.strictEqual(observed[3], 11.5);
            assert.strictEqual(observed[4], 12.0);

            // 11b. Lagging 0.25s steps (would trigger >0.2s drift snap in old code) stay monotonic
            reportedTime = 12.25;
            let s = await ciderModel.fetchCurrentTrack(); // mockNowMs is +500ms -> local 12.5
            assert.strictEqual(s.progressSeconds, 12.5);
            mockNowMs += 500;
            reportedTime = 12.75;
            s = await ciderModel.fetchCurrentTrack(); // local 13.0 vs server 12.75 (0.25s behind)
            assert.strictEqual(s.progressSeconds, 13.0);

            // 11c. Transient /is-playing failure mid-song must not flip isPlaying to false or jump back
            isPlayingStatus = 'fail';
            mockNowMs += 500;
            reportedTime = 13.2;
            s = await ciderModel.fetchCurrentTrack();
            assert.strictEqual(s.isPlaying, true);
            assert.strictEqual(s.progressSeconds, 13.5);
            isPlayingStatus = 'ok';

            // 11d. Explicit backward seek immediately snaps backwards
            mockNowMs += 500;
            reportedTime = 5.0;
            s = await ciderModel.fetchCurrentTrack();
            assert.strictEqual(s.progressSeconds, 5.0);

            // 11e. Explicit forward seek immediately snaps forwards
            mockNowMs += 500;
            reportedTime = 25.0;
            s = await ciderModel.fetchCurrentTrack();
            assert.strictEqual(s.progressSeconds, 25.0);

            // 11f. Frozen server timestamp for >= 2.5s detects stall and re-syncs
            for (let i = 0; i < 5; i++) {
                mockNowMs += 500;
                s = await ciderModel.fetchCurrentTrack();
            }
            assert.strictEqual(s.progressSeconds, 25.0);
        }

        console.log('All Cider tests passed!');
    } finally {
        performance.now = originalPerformanceNow;
        global.fetch = originalFetch;
        (global as any).document = originalDocument;
        (global as any).window = originalWindow;
        storage.getItem = originalStorageGetItem;
        storage.setItem = originalStorageSetItem;
        Object.assign(spotifyPresenter, { activeSource: originalSource });
    }
}

runTests().catch(err => {
    console.error('Cider tests failed!');
    console.error(err);
    process.exit(1);
});
