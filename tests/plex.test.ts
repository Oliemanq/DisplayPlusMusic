import assert from 'assert';
import plexModel, {
    buildPlexHeaders,
    normalizePlexBaseUrl,
} from '../src/model/plexModel';
import { fetchLyrics, lyricsFromPlexText } from '../src/model/lyricsModel';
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
    console.log('Starting Plex Tests...\n');

    const originalFetch = global.fetch;
    const originalDocument = (global as any).document;
    const originalWindow = (global as any).window;
    const originalPerformanceNow = performance.now.bind(performance);
    const originalStorageGetItem = storage.getItem;
    const originalStorageSetItem = storage.setItem;
    const originalSource = spotifyPresenter.getActiveSource();

    try {
        // 1. URL normalization and Plex headers
        assert.strictEqual(
            normalizePlexBaseUrl('  https://plex.example.com/web/index.html///  '),
            'https://plex.example.com',
        );
        assert.strictEqual(
            normalizePlexBaseUrl('http://192.168.1.10:32400/web/'),
            'http://192.168.1.10:32400',
        );

        const headers = buildPlexHeaders('tok-xyz', 'client-123');
        assert.strictEqual(headers.Accept, 'application/json');
        assert.strictEqual(headers['X-Plex-Token'], 'tok-xyz');
        assert.strictEqual(headers['X-Plex-Client-Identifier'], 'client-123');

        // 2. Credential validation edge cases
        storage.getItem = async () => null;
        {
            const empty = await plexModel.validateCredentials('', '');
            assert.strictEqual(empty.ok, false);
            if (!empty.ok) assert.strictEqual(empty.invalidField, 'all');

            const noToken = await plexModel.validateCredentials('http://192.168.1.10:32400', '');
            assert.strictEqual(noToken.ok, false);
            if (!noToken.ok) assert.strictEqual(noToken.invalidField, 'token');

            const noScheme = await plexModel.validateCredentials('192.168.1.10:32400', 'tok');
            assert.strictEqual(noScheme.ok, false);
            if (!noScheme.ok) assert.strictEqual(noScheme.invalidField, 'url');

            const ftpScheme = await plexModel.validateCredentials('ftp://plex.example.com:32400', 'tok');
            assert.strictEqual(ftpScheme.ok, false);
            if (!ftpScheme.ok) assert.strictEqual(ftpScheme.invalidField, 'url');
        }

        // 3. 401/403 -> token error
        global.fetch = (async () => ({
            ok: false,
            status: 401,
            json: async () => null,
        }) as Response) as typeof fetch;
        {
            const res = await plexModel.validateCredentials('https://plex.example.com', 'bad-token');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'token');
        }

        // 4. 404 / invalid JSON / timeout / network failure -> url error
        global.fetch = (async () => ({
            ok: false,
            status: 404,
            json: async () => null,
        }) as Response) as typeof fetch;
        {
            const res = await plexModel.validateCredentials('https://plex.example.com', 'tok');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'url');
        }

        global.fetch = (async () => ({
            ok: true,
            status: 200,
            json: async () => ({ notPlex: true }),
        }) as Response) as typeof fetch;
        {
            const res = await plexModel.validateCredentials('https://plex.example.com', 'tok');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'url');
        }

        global.fetch = (async () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            throw err;
        }) as typeof fetch;
        {
            const res = await plexModel.validateCredentials('https://plex.example.com', 'tok');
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
            const res = await plexModel.validateCredentials('https://plex.example.com', 'tok');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'url');
        }

        // 5. ViewPresenter.saveAndAuthorize with Plex
        const elements: Record<string, MockElement> = {
            'music-source': createMockElement('music-source', 'plex'),
            'plex-base-url': createMockElement('plex-base-url', 'https://plex.example.com/web/'),
            'plex-token': createMockElement('plex-token', 'bad-token'),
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
            json: async () => null,
        }) as Response) as typeof fetch;

        await viewPresenter.saveAndAuthorize();
        assert.deepStrictEqual(stored, {}, 'Nothing should be persisted on failed Plex check');
        assert.strictEqual(reloadCount, 0);
        assert.strictEqual(elements['auth-error'].hidden, false);
        assert.strictEqual(elements['plex-token'].getAttribute('aria-invalid'), 'true');
        assert.strictEqual(elements['plex-base-url'].getAttribute('aria-invalid'), 'false');

        elements['plex-token'].value = 'plex-owner-token';
        global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(input.toString());
            assert.strictEqual(url.pathname, '/status/sessions');
            const reqHeaders = init?.headers as Record<string, string>;
            assert.strictEqual(reqHeaders['X-Plex-Token'], 'plex-owner-token');
            return {
                ok: true,
                status: 200,
                json: async () => ({ MediaContainer: { size: 0 } }),
            } as Response;
        }) as typeof fetch;

        await viewPresenter.saveAndAuthorize();
        assert.strictEqual(stored.music_source, 'plex');
        assert.strictEqual(stored.plex_base_url, 'https://plex.example.com');
        assert.strictEqual(stored.plex_token, 'plex-owner-token');
        assert.ok(stored.plex_client_identifier);
        assert.strictEqual(reloadCount, 1);

        // 6. Sessions polling, /clients control capability check, playback controls, and playQueue next track
        await plexModel.init();
        Object.assign(spotifyPresenter, { activeSource: 'plex' });

        const controlCalls: Array<{ path: string; target: string }> = [];
        global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(input.toString());
            const reqHeaders = init?.headers as Record<string, string>;
            assert.strictEqual(reqHeaders['X-Plex-Token'], 'plex-owner-token');

            if (url.pathname === '/status/sessions') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        MediaContainer: {
                            size: 2,
                            Metadata: [
                                {
                                    ratingKey: '900',
                                    type: 'track',
                                    title: 'Web Track',
                                    grandparentTitle: 'Web Artist',
                                    parentTitle: 'Web Album',
                                    duration: 200_000,
                                    viewOffset: 15_000,
                                    Player: {
                                        machineIdentifier: 'client-web',
                                        product: 'Plex Web',
                                        title: 'Chrome',
                                        state: 'playing',
                                    },
                                },
                                {
                                    ratingKey: '1001',
                                    type: 'track',
                                    title: 'Harder, Better, Faster, Stronger',
                                    grandparentTitle: 'Various Artists',
                                    originalTitle: 'Daft Punk',
                                    parentTitle: 'Discovery',
                                    duration: 224_000,
                                    viewOffset: 42_500,
                                    playQueueID: 77,
                                    playQueueItemID: 501,
                                    Player: {
                                        machineIdentifier: 'client-plexamp',
                                        product: 'Plexamp',
                                        title: 'Desktop',
                                        state: 'playing',
                                    },
                                },
                            ],
                        },
                    }),
                } as Response;
            }

            if (url.pathname === '/clients') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        MediaContainer: {
                            Server: [
                                {
                                    machineIdentifier: 'client-plexamp',
                                    product: 'Plexamp',
                                    protocolCapabilities: 'timeline,playback,navigation,playqueues',
                                },
                                {
                                    machineIdentifier: 'client-no-playback',
                                    product: 'Plex Viewer',
                                    protocolCapabilities: 'timeline,navigation',
                                },
                            ],
                        },
                    }),
                } as Response;
            }

            if (url.pathname === '/playQueues/77') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        MediaContainer: {
                            playQueueSelectedItemID: 501,
                            Metadata: [
                                {
                                    playQueueItemID: 501,
                                    ratingKey: '1001',
                                    type: 'track',
                                    title: 'Harder, Better, Faster, Stronger',
                                    grandparentTitle: 'Daft Punk',
                                    parentTitle: 'Discovery',
                                    duration: 224_000,
                                },
                                {
                                    playQueueItemID: 502,
                                    ratingKey: '1002',
                                    type: 'track',
                                    title: 'Crescendolls',
                                    grandparentTitle: 'Daft Punk',
                                    parentTitle: 'Discovery',
                                    duration: 211_000,
                                },
                            ],
                        },
                    }),
                } as Response;
            }

            if (url.pathname.startsWith('/player/playback/')) {
                assert.strictEqual(init?.method, 'GET');
                assert.strictEqual(url.searchParams.get('type'), 'music');
                controlCalls.push({
                    path: url.pathname,
                    target: reqHeaders['X-Plex-Target-Client-Identifier'],
                });
                return { ok: true, status: 200, json: async () => ({}) } as Response;
            }

            return { ok: false, status: 404, json: async () => null } as Response;
        }) as typeof fetch;

        await plexModel.setSelectedPlaybackClient('client-plexamp');
        const current = await plexModel.fetchCurrentTrack();
        assert.strictEqual(current.songID, '1001');
        assert.strictEqual(current.title, 'Harder, Better, Faster, Stronger');
        assert.strictEqual(current.artist, 'Daft Punk');
        assert.strictEqual(current.album, 'Discovery');
        assert.strictEqual(current.durationSeconds, 224);
        assert.strictEqual(current.progressSeconds, 42.5);
        assert.strictEqual(current.isPlaying, true);
        assert.strictEqual(plexModel.supportsControl(), true);
        assert.strictEqual(spotifyPresenter.supportsPlaybackControl(), true);

        const next = await plexModel.fetchNextTrack();
        assert.ok(next);
        assert.strictEqual(next.songID, '1002');
        assert.strictEqual(next.title, 'Crescendolls');

        await plexModel.song_Pause();
        assert.strictEqual(plexModel.currentSong.isPlaying, false);
        await plexModel.song_Play();
        assert.strictEqual(plexModel.currentSong.isPlaying, true);
        await plexModel.song_Forward();
        await plexModel.song_Back();
        assert.deepStrictEqual(controlCalls, [
            { path: '/player/playback/pause', target: 'client-plexamp' },
            { path: '/player/playback/play', target: 'client-plexamp' },
            { path: '/player/playback/skipNext', target: 'client-plexamp' },
            { path: '/player/playback/skipPrevious', target: 'client-plexamp' },
        ]);

        // Switching to Plex Web (not in /clients) disables playback controls
        await spotifyPresenter.setPlexClient('client-web');
        assert.strictEqual(plexModel.currentSong.title, 'Web Track');
        assert.strictEqual(plexModel.supportsControl(), false);
        assert.strictEqual(spotifyPresenter.supportsPlaybackControl(), false);
        assert.strictEqual(plexModel.getPlaybackClients().length, 2);

        // 7. Progress interpolation with ~10s viewOffset cadence
        {
            let mockNowMs = 10_000;
            performance.now = () => mockNowMs;

            await plexModel.init();
            await plexModel.setSelectedPlaybackClient('client-smooth');

            let reportedOffsetMs = 10_000;
            global.fetch = (async (input: string | URL | Request) => {
                const url = new URL(input.toString());
                if (url.pathname === '/status/sessions') {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            MediaContainer: {
                                Metadata: [{
                                    ratingKey: 'smooth-plex-1',
                                    type: 'track',
                                    title: 'Smooth Plex Track',
                                    grandparentTitle: 'Artist',
                                    parentTitle: 'Album',
                                    duration: 180_000,
                                    viewOffset: reportedOffsetMs,
                                    Player: {
                                        machineIdentifier: 'client-smooth',
                                        product: 'Plexamp',
                                        state: 'playing',
                                    },
                                }],
                            },
                        }),
                    } as Response;
                }
                if (url.pathname === '/clients') {
                    return { ok: true, status: 200, json: async () => ({ MediaContainer: {} }) } as Response;
                }
                return { ok: false, status: 404, json: async () => null } as Response;
            }) as typeof fetch;

            const observed: number[] = [];
            for (let i = 0; i < 6; i++) {
                const s = await plexModel.fetchCurrentTrack();
                observed.push(s.progressSeconds);
                mockNowMs += 500;
            }
            assert.deepStrictEqual(observed, [10.0, 10.5, 11.0, 11.5, 12.0, 12.5]);

            // Backward seek snaps immediately
            reportedOffsetMs = 4_000;
            let s = await plexModel.fetchCurrentTrack();
            assert.strictEqual(s.progressSeconds, 4.0);

            // Forward seek snaps immediately
            mockNowMs += 500;
            reportedOffsetMs = 30_000;
            s = await plexModel.fetchCurrentTrack();
            assert.strictEqual(s.progressSeconds, 30.0);

            // Stall timeout (>= 15s) re-syncs
            mockNowMs += 15_000;
            s = await plexModel.fetchCurrentTrack();
            assert.strictEqual(s.progressSeconds, 30.0);
        }

        // 8. Plex server lyrics (LRC, offset, multi-timestamp, inline eLRC, and Lrcmux fallback/toggle)
        {
            const parsedLrc = lyricsFromPlexText([
                '[ar:Daft Punk]',
                '[offset:500]',
                '[00:01.50][00:10.50]Chorus line',
                '[00:03.50]<00:03.50>Hello <00:04.00>world<00:04.50>',
            ].join('\n'));
            assert.ok(parsedLrc.syncedLyrics);
            const lines = Lyrics.parseLines(parsedLrc.syncedLyrics);
            assert.strictEqual(lines[0].time, 1);
            assert.strictEqual(lines[0].text, 'Chorus line');
            assert.strictEqual(lines[1].text, 'Hello world');
            assert.deepStrictEqual(lines[1].words?.map(w => w.text), ['Hello', ' world']);
            assert.strictEqual(lines[2].text, '~ ♪♪♪ ~');
            assert.strictEqual(lines[3].time, 10);
            assert.strictEqual(lines[3].text, 'Chorus line');

            Object.assign(spotifyPresenter, { activeSource: 'plex' });
            global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
                const url = new URL(input.toString());
                const reqHeaders = init?.headers as Record<string, string>;
                assert.strictEqual(reqHeaders['X-Plex-Token'], 'plex-owner-token');

                if (url.pathname === '/library/metadata/1001') {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            MediaContainer: {
                                Metadata: [{
                                    Media: [{
                                        Part: [{
                                            Stream: [{
                                                id: 88,
                                                streamType: 4,
                                                format: 'lrc',
                                                timed: true,
                                                key: '/library/streams/88',
                                            }],
                                        }],
                                    }],
                                }],
                            },
                        }),
                    } as Response;
                }
                if (url.pathname === '/library/streams/88') {
                    return {
                        ok: true,
                        status: 200,
                        text: async () => '[00:01.00]From Plex stream',
                    } as Response;
                }
                return { ok: false, status: 404 } as Response;
            }) as typeof fetch;

            const plexLyrics = await fetchLyrics({
                songID: '1001',
                title: 'Harder, Better, Faster, Stronger',
                artist: 'Daft Punk',
                album: 'Discovery',
                durationSeconds: 224,
            });
            assert.strictEqual(plexLyrics.source, 'Plex');
            assert.strictEqual(plexLyrics.syncedLyrics, '[00:01.00]From Plex stream');

            // Unsynced Plex stream falls back to Lrcmux
            global.fetch = (async (input: string | URL | Request) => {
                const url = new URL(input.toString());
                if (url.pathname === '/library/metadata/1001') {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            MediaContainer: {
                                Metadata: [{
                                    Media: [{
                                        Part: [{
                                            Stream: [{
                                                id: 89,
                                                streamType: 4,
                                                format: 'txt',
                                                timed: false,
                                                key: '/library/streams/89',
                                            }],
                                        }],
                                    }],
                                }],
                            },
                        }),
                    } as Response;
                }
                if (url.pathname === '/library/streams/89') {
                    return {
                        ok: true,
                        status: 200,
                        text: async () => 'Unsynced Plex line',
                    } as Response;
                }
                assert.strictEqual(url.hostname, 'api.lrcmux.dev');
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        meta: { level: 'line' },
                        lines: [{ start: 1000, text: 'Synced from Lrcmux' }],
                    }),
                } as Response;
            }) as typeof fetch;

            const lrcmuxFallback = await fetchLyrics({
                songID: '1001',
                title: 'Harder, Better, Faster, Stronger',
                artist: 'Daft Punk',
                album: 'Discovery',
                durationSeconds: 224,
            });
            assert.strictEqual(lrcmuxFallback.source, 'Lrcmux');
            assert.strictEqual(lrcmuxFallback.syncedLyrics, '[00:01.00]Synced from Lrcmux');

            // Toggle plex_use_server_lyrics = 'false' skips Plex metadata/stream calls
            stored.plex_use_server_lyrics = 'false';
            let hitPlex = false;
            global.fetch = (async (input: string | URL | Request) => {
                const url = new URL(input.toString());
                if (url.hostname === 'plex.example.com') {
                    hitPlex = true;
                }
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        meta: { level: 'line' },
                        lines: [{ start: 2000, text: 'Lrcmux only' }],
                    }),
                } as Response;
            }) as typeof fetch;

            const toggleOff = await fetchLyrics({
                songID: '1001',
                title: 'Harder, Better, Faster, Stronger',
                artist: 'Daft Punk',
                album: 'Discovery',
                durationSeconds: 224,
            });
            assert.strictEqual(hitPlex, false);
            assert.strictEqual(toggleOff.source, 'Lrcmux');
        }

        console.log('All Plex tests passed!');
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
    console.error('Plex tests failed!');
    console.error(err);
    process.exit(1);
});
