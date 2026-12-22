import assert from 'assert';
import jellyfinModel, {
    buildJellyfinAuthHeader,
    normalizeJellyfinBaseUrl,
} from '../src/model/jellyfinModel';
import navidromeModel from '../src/model/navidromeModel';
import { fetchLyrics, lyricsFromJellyfin } from '../src/model/lyricsModel';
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
    console.log('Starting Jellyfin Tests...\n');

    const originalFetch = global.fetch;
    const originalDocument = (global as any).document;
    const originalWindow = (global as any).window;
    const originalPerformanceNow = performance.now.bind(performance);
    const originalStorageGetItem = storage.getItem;
    const originalStorageSetItem = storage.setItem;
    const originalSource = spotifyPresenter.getActiveSource();

    try {
        // 1. URL normalization and auth header formatting
        assert.strictEqual(
            normalizeJellyfinBaseUrl('  https://jf.example.com/web/index.html///  '),
            'https://jf.example.com',
        );
        assert.strictEqual(
            normalizeJellyfinBaseUrl('https://jf.example.com/jellyfin/web/'),
            'https://jf.example.com/jellyfin',
        );
        assert.strictEqual(
            normalizeJellyfinBaseUrl('http://192.168.1.20:8096/'),
            'http://192.168.1.20:8096',
        );

        const headerWithoutToken = buildJellyfinAuthHeader('dev-123');
        assert.ok(headerWithoutToken.startsWith('MediaBrowser '));
        assert.ok(headerWithoutToken.includes('DeviceId="dev-123"'));
        assert.ok(!headerWithoutToken.includes('Token='));

        const headerWithToken = buildJellyfinAuthHeader('dev-123', 'tok-abc');
        assert.ok(headerWithToken.includes('Token="tok-abc"'));

        // 2. Credential validation edge cases
        storage.getItem = async () => null;
        {
            const empty = await jellyfinModel.validateCredentials('', '', '');
            assert.strictEqual(empty.ok, false);
            if (!empty.ok) assert.strictEqual(empty.invalidField, 'all');

            const noScheme = await jellyfinModel.validateCredentials('jf.example.com', 'alice', 'pw');
            assert.strictEqual(noScheme.ok, false);
            if (!noScheme.ok) assert.strictEqual(noScheme.invalidField, 'url');

            const ftpScheme = await jellyfinModel.validateCredentials('ftp://jf.example.com', 'alice', 'pw');
            assert.strictEqual(ftpScheme.ok, false);
            if (!ftpScheme.ok) assert.strictEqual(ftpScheme.invalidField, 'url');
        }

        // 3. 401 -> credentials error
        global.fetch = (async () => ({
            ok: false,
            status: 401,
            json: async () => null,
        }) as Response) as typeof fetch;
        {
            const res = await jellyfinModel.validateCredentials('https://jf.example.com', 'alice', 'wrong');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'credentials');
        }

        // 4. 404 / timeout / network error -> url error
        global.fetch = (async () => ({
            ok: false,
            status: 404,
            json: async () => null,
        }) as Response) as typeof fetch;
        {
            const res = await jellyfinModel.validateCredentials('https://jf.example.com', 'alice', 'pw');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'url');
        }

        global.fetch = (async () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            throw err;
        }) as typeof fetch;
        {
            const res = await jellyfinModel.validateCredentials('https://jf.example.com', 'alice', 'pw');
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
            const res = await jellyfinModel.validateCredentials('https://jf.example.com', 'alice', 'pw');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'url');
        }

        // 5. ViewPresenter.saveAndAuthorize with Jellyfin (failure does not persist; success persists token)
        const elements: Record<string, MockElement> = {
            'music-source': createMockElement('music-source', 'jellyfin'),
            'jellyfin-base-url': createMockElement('jellyfin-base-url', 'https://jf.example.com/web/'),
            'jellyfin-username': createMockElement('jellyfin-username', 'alice'),
            'jellyfin-password': createMockElement('jellyfin-password', 'bad-pass'),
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
        assert.deepStrictEqual(stored, {}, 'Nothing should be stored on failed Jellyfin auth');
        assert.strictEqual(reloadCount, 0);
        assert.strictEqual(elements['auth-error'].hidden, false);
        assert.strictEqual(elements['jellyfin-username'].getAttribute('aria-invalid'), 'true');
        assert.strictEqual(elements['jellyfin-password'].getAttribute('aria-invalid'), 'true');
        assert.strictEqual(elements['jellyfin-base-url'].getAttribute('aria-invalid'), 'false');

        elements['jellyfin-password'].value = 'secret';
        global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(input.toString());
            assert.strictEqual(url.pathname, '/Users/AuthenticateByName');
            assert.strictEqual(init?.method, 'POST');
            const headers = init?.headers as Record<string, string>;
            assert.ok(headers.Authorization.startsWith('MediaBrowser '));
            const body = JSON.parse(String(init?.body));
            assert.deepStrictEqual(body, { Username: 'alice', Pw: 'secret' });

            return {
                ok: true,
                status: 200,
                json: async () => ({
                    AccessToken: 'jf-token-123',
                    User: { Id: 'user-1', Name: 'alice' },
                }),
            } as Response;
        }) as typeof fetch;

        await viewPresenter.saveAndAuthorize();
        assert.strictEqual(stored.music_source, 'jellyfin');
        assert.strictEqual(stored.jellyfin_base_url, 'https://jf.example.com');
        assert.strictEqual(stored.jellyfin_access_token, 'jf-token-123');
        assert.strictEqual(stored.jellyfin_user_id, 'user-1');
        assert.strictEqual(stored.jellyfin_username, 'alice');
        assert.ok(stored.jellyfin_device_id);
        assert.strictEqual(reloadCount, 1);

        // 6. Sessions polling, multi-client selection, playback controls, and next track queue
        await jellyfinModel.init();
        Object.assign(spotifyPresenter, { activeSource: 'jellyfin' });

        const controlCalls: string[] = [];
        global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(input.toString());
            const headers = init?.headers as Record<string, string>;
            assert.ok(headers.Authorization.includes('Token="jf-token-123"'));

            if (url.pathname === '/Sessions') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => [
                        {
                            Id: 'session-finamp',
                            UserId: 'user-1',
                            Client: 'Finamp',
                            DeviceName: 'iPhone',
                            DeviceId: 'dev-finamp',
                            SupportsMediaControl: false,
                            PlayState: { PositionTicks: 150_000_000, IsPaused: false },
                            NowPlayingItem: {
                                Id: 'track-finamp',
                                Name: 'Phone Track',
                                Type: 'Audio',
                                MediaType: 'Audio',
                                Artists: ['Mobile Artist'],
                                Album: 'Mobile Album',
                                RunTimeTicks: 1_800_000_000,
                            },
                        },
                        {
                            Id: 'session-web',
                            UserId: 'user-1',
                            Client: 'Jellyfin Web',
                            DeviceName: 'Firefox',
                            DeviceId: 'dev-web',
                            SupportsMediaControl: true,
                            PlayState: { PositionTicks: 425_000_000, IsPaused: false },
                            PlaylistItemId: 'playlistItem0',
                            NowPlayingQueue: [
                                { Id: 'track-1', PlaylistItemId: 'playlistItem0' },
                                { Id: 'track-2', PlaylistItemId: 'playlistItem1' },
                            ],
                            NowPlayingItem: {
                                Id: 'track-1',
                                Name: 'Digital Love',
                                Type: 'Audio',
                                MediaType: 'Audio',
                                Artists: ['Daft Punk', 'Guest'],
                                Album: 'Discovery',
                                RunTimeTicks: 2_980_000_000,
                            },
                        },
                    ],
                } as Response;
            }

            if (url.pathname === '/Users/user-1/Items/track-2') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        Id: 'track-2',
                        Name: 'Harder, Better, Faster, Stronger',
                        Artists: ['Daft Punk'],
                        Album: 'Discovery',
                        RunTimeTicks: 2_240_000_000,
                    }),
                } as Response;
            }

            if (url.pathname.startsWith('/Sessions/session-web/Playing/')) {
                assert.strictEqual(init?.method, 'POST');
                controlCalls.push(url.pathname);
                return { ok: true, status: 204, json: async () => null } as Response;
            }

            return { ok: false, status: 404, json: async () => null } as Response;
        }) as typeof fetch;

        // Select web client explicitly and verify playback controls + metadata
        await jellyfinModel.setSelectedPlaybackClient('dev-web');
        const current = await jellyfinModel.fetchCurrentTrack();
        assert.strictEqual(current.songID, 'track-1');
        assert.strictEqual(current.title, 'Digital Love');
        assert.strictEqual(current.artist, 'Daft Punk, Guest');
        assert.strictEqual(current.album, 'Discovery');
        assert.strictEqual(current.durationSeconds, 298);
        assert.strictEqual(current.progressSeconds, 42.5);
        assert.strictEqual(current.isPlaying, true);
        assert.strictEqual(jellyfinModel.supportsControl(), true);
        assert.strictEqual(spotifyPresenter.supportsPlaybackControl(), true);

        const next = await jellyfinModel.fetchNextTrack();
        assert.ok(next);
        assert.strictEqual(next.songID, 'track-2');
        assert.strictEqual(next.title, 'Harder, Better, Faster, Stronger');

        await jellyfinModel.song_Pause();
        assert.strictEqual(jellyfinModel.currentSong.isPlaying, false);
        await jellyfinModel.song_Play();
        assert.strictEqual(jellyfinModel.currentSong.isPlaying, true);
        await jellyfinModel.song_Forward();
        await jellyfinModel.song_Back();
        assert.deepStrictEqual(controlCalls, [
            '/Sessions/session-web/Playing/Pause',
            '/Sessions/session-web/Playing/Unpause',
            '/Sessions/session-web/Playing/NextTrack',
            '/Sessions/session-web/Playing/PreviousTrack',
        ]);

        // Switching to a read-only Jellyfin client hides playback controls
        await spotifyPresenter.setJellyfinClient('dev-finamp');
        assert.strictEqual(jellyfinModel.currentSong.title, 'Phone Track');
        assert.strictEqual(jellyfinModel.supportsControl(), false);
        assert.strictEqual(spotifyPresenter.supportsPlaybackControl(), false);
        assert.strictEqual(jellyfinModel.getPlaybackClients().length, 2);

        // Ensure Navidrome no longer supports playback controls
        Object.assign(spotifyPresenter, { activeSource: 'navidrome' });
        assert.strictEqual(spotifyPresenter.supportsPlaybackControl(), false);
        assert.strictEqual('supportsControl' in navidromeModel, false);

        // 7. Jellyfin progress interpolation with 5-10s PositionTicks reporting cadence
        {
            Object.assign(spotifyPresenter, { activeSource: 'jellyfin' });
            let mockNowMs = 10_000;
            performance.now = () => mockNowMs;

            await jellyfinModel.init();
            await jellyfinModel.setSelectedPlaybackClient('dev-smooth');

            let reportedTicks = 100_000_000; // 10.0s
            global.fetch = (async (input: string | URL | Request) => {
                const url = new URL(input.toString());
                if (url.pathname === '/Sessions') {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => [
                            {
                                Id: 'session-smooth',
                                UserId: 'user-1',
                                Client: 'Jellyfin Web',
                                DeviceId: 'dev-smooth',
                                SupportsMediaControl: true,
                                PlayState: { PositionTicks: reportedTicks, IsPaused: false },
                                NowPlayingItem: {
                                    Id: 'smooth-jf-1',
                                    Name: 'Smooth Track',
                                    Type: 'Audio',
                                    Artists: ['Artist'],
                                    Album: 'Album',
                                    RunTimeTicks: 1_800_000_000,
                                },
                            },
                        ],
                    } as Response;
                }
                return { ok: false, status: 404, json: async () => null } as Response;
            }) as typeof fetch;

            const observed: number[] = [];
            for (let i = 0; i < 6; i++) {
                const s = await jellyfinModel.fetchCurrentTrack();
                observed.push(s.progressSeconds);
                mockNowMs += 500;
            }
            assert.deepStrictEqual(observed, [10.0, 10.5, 11.0, 11.5, 12.0, 12.5]);

            // Fresh progress tick matching elapsed time stays smooth
            reportedTicks = 130_000_000; // 13.0s
            let s = await jellyfinModel.fetchCurrentTrack();
            assert.strictEqual(s.progressSeconds, 13.0);

            // Backward seek snaps immediately
            mockNowMs += 500;
            reportedTicks = 40_000_000; // 4.0s
            s = await jellyfinModel.fetchCurrentTrack();
            assert.strictEqual(s.progressSeconds, 4.0);

            // Forward seek snaps immediately
            mockNowMs += 500;
            reportedTicks = 300_000_000; // 30.0s
            s = await jellyfinModel.fetchCurrentTrack();
            assert.strictEqual(s.progressSeconds, 30.0);

            // Stall timeout (>= 15s unchanged PositionTicks) snaps back to server
            mockNowMs += 15_000;
            s = await jellyfinModel.fetchCurrentTrack();
            assert.strictEqual(s.progressSeconds, 30.0);
        }

        // 8. Jellyfin lyrics parsing (line-level, 10.11+ Cues, inline eLRC, and unsynced fallback)
        {
            const lineSynced = lyricsFromJellyfin({
                Metadata: { IsSynced: true },
                Lyrics: [
                    { Text: 'First line', Start: 12_500_000 },
                    { Text: 'Second line', Start: 25_000_000 },
                ],
            });
            assert.strictEqual(
                lineSynced.syncedLyrics,
                '[00:01.25]First line\n[00:02.50]Second line',
            );

            const cueSynced = lyricsFromJellyfin({
                Lyrics: [
                    {
                        Text: 'Ward romance',
                        Start: 10_000_000,
                        Cues: [
                            { Position: 0, EndPosition: 4, Start: 10_000_000, End: 16_000_000 },
                            { Position: 5, EndPosition: 12, Start: 16_000_000, End: 25_000_000 },
                        ],
                    },
                ],
            });
            const parsedCueLine = Lyrics.parseLines(cueSynced.syncedLyrics!)[0];
            assert.strictEqual(parsedCueLine.text, 'Ward romance');
            assert.deepStrictEqual(parsedCueLine.words?.map(w => w.text), ['Ward', ' romance']);

            const inlineElrc = lyricsFromJellyfin({
                Lyrics: [
                    {
                        Text: '<00:01.00>Hello <00:01.50>world<00:02.00>',
                        Start: 10_000_000,
                    },
                ],
            });
            const parsedInline = Lyrics.parseLines(inlineElrc.syncedLyrics!)[0];
            assert.strictEqual(parsedInline.text, 'Hello world');
            assert.deepStrictEqual(parsedInline.words?.map(w => w.text), ['Hello', ' world']);
            assert.strictEqual(parsedInline.words?.map(w => w.text).join(''), parsedInline.text);

            // fetchLyrics hits Jellyfin /Audio/{id}/Lyrics when enabled
            Object.assign(spotifyPresenter, { activeSource: 'jellyfin' });
            global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
                const url = new URL(input.toString());
                assert.strictEqual(url.pathname, '/Audio/track-1/Lyrics');
                const headers = init?.headers as Record<string, string>;
                assert.ok(headers.Authorization.includes('Token="jf-token-123"'));
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        Lyrics: [{ Text: 'From Jellyfin', Start: 10_000_000 }],
                    }),
                } as Response;
            }) as typeof fetch;

            const serverLyrics = await fetchLyrics({
                songID: 'track-1',
                title: 'Digital Love',
                artist: 'Daft Punk',
                album: 'Discovery',
                durationSeconds: 298,
            });
            assert.strictEqual(serverLyrics.source, 'Jellyfin');
            assert.strictEqual(serverLyrics.syncedLyrics, '[00:01.00]From Jellyfin');

            // Unsynced Jellyfin lyrics fall back to Lrcmux for synced lyrics
            global.fetch = (async (input: string | URL | Request) => {
                const url = new URL(input.toString());
                if (url.pathname === '/Audio/track-1/Lyrics') {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            Lyrics: [{ Text: 'Unsynced line', Start: null }],
                        }),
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
                songID: 'track-1',
                title: 'Digital Love',
                artist: 'Daft Punk',
                album: 'Discovery',
                durationSeconds: 298,
            });
            assert.strictEqual(lrcmuxFallback.source, 'Lrcmux');
            assert.strictEqual(lrcmuxFallback.syncedLyrics, '[00:01.00]Synced from Lrcmux');

            // Toggle jellyfin_use_server_lyrics = 'false' skips server lyrics completely
            stored.jellyfin_use_server_lyrics = 'false';
            let hitJellyfinLyrics = false;
            global.fetch = (async (input: string | URL | Request) => {
                const url = new URL(input.toString());
                if (url.hostname === 'jf.example.com') {
                    hitJellyfinLyrics = true;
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
                songID: 'track-1',
                title: 'Digital Love',
                artist: 'Daft Punk',
                album: 'Discovery',
                durationSeconds: 298,
            });
            assert.strictEqual(hitJellyfinLyrics, false);
            assert.strictEqual(toggleOff.source, 'Lrcmux');
        }

        console.log('All Jellyfin tests passed!');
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
    console.error('Jellyfin tests failed!');
    console.error(err);
    process.exit(1);
});
