import assert from 'assert';
import navidromeModel from '../src/model/navidromeModel';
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
    console.log('Starting Navidrome Auth Tests...\n');

    const originalFetch = global.fetch;
    const originalDocument = (global as any).document;
    const originalWindow = (global as any).window;
    const originalStorageSetItem = storage.setItem;

    try {
        // 1. Validation: missing inputs
        {
            const res = await navidromeModel.validateCredentials('', 'user', 'pass');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'all');
        }

        // 2. Validation: invalid URL format / scheme
        {
            const noScheme = await navidromeModel.validateCredentials('music.example.com', 'user', 'pass');
            assert.strictEqual(noScheme.ok, false);
            if (!noScheme.ok) assert.strictEqual(noScheme.invalidField, 'url');

            const ftpScheme = await navidromeModel.validateCredentials('ftp://music.example.com', 'user', 'pass');
            assert.strictEqual(ftpScheme.ok, false);
            if (!ftpScheme.ok) assert.strictEqual(ftpScheme.invalidField, 'url');
        }

        // 3. Validation: Subsonic status !== ok
        global.fetch = (async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                'subsonic-response': {
                    status: 'failed',
                    error: { message: 'Wrong username or password' },
                },
            }),
        }) as Response) as typeof fetch;
        {
            const res = await navidromeModel.validateCredentials('https://nav.example.com/', 'user', 'wrong');
            assert.strictEqual(res.ok, false);
            if (!res.ok) {
                assert.strictEqual(res.error, 'Wrong username or password');
                assert.strictEqual(res.invalidField, 'credentials');
            }
        }

        // 4. Validation: Non-Subsonic HTML 200 response
        global.fetch = (async () => ({
            ok: true,
            status: 200,
            json: async () => {
                throw new SyntaxError('Unexpected token <');
            },
        }) as unknown as Response) as typeof fetch;
        {
            const res = await navidromeModel.validateCredentials('https://nav.example.com/app', 'user', 'pass');
            assert.strictEqual(res.ok, false);
            if (!res.ok) {
                assert.strictEqual(res.invalidField, 'url');
            }
        }

        // 5. Validation: HTTP 404
        global.fetch = (async () => ({
            ok: false,
            status: 404,
            json: async () => {
                throw new SyntaxError('Not JSON');
            },
        }) as unknown as Response) as typeof fetch;
        {
            const res = await navidromeModel.validateCredentials('https://nav.example.com', 'user', 'pass');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'url');
        }

        // 6. Validation: Timeout (AbortError)
        global.fetch = (async () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            throw err;
        }) as typeof fetch;
        {
            const res = await navidromeModel.validateCredentials('https://nav.example.com', 'user', 'pass');
            assert.strictEqual(res.ok, false);
            if (!res.ok) {
                assert.strictEqual(res.invalidField, 'url');
                assert.ok(res.error.toLowerCase().includes('timed out'));
            }
        }

        // 7. Validation: Network failure
        global.fetch = (async () => {
            throw new TypeError('Failed to fetch');
        }) as typeof fetch;
        {
            const res = await navidromeModel.validateCredentials('https://nav.example.com', 'user', 'pass');
            assert.strictEqual(res.ok, false);
            if (!res.ok) assert.strictEqual(res.invalidField, 'url');
        }

        // 8. Validation: Success normalizes trailing slash and inspects URL/params
        global.fetch = (async (input: string | URL | Request) => {
            const url = new URL(input.toString());
            assert.strictEqual(url.origin, 'https://nav.example.com');
            assert.strictEqual(url.pathname, '/sub/rest/getNowPlaying.view');
            assert.strictEqual(url.searchParams.get('u'), 'alice');
            assert.strictEqual(url.searchParams.get('p'), 'secret');
            assert.strictEqual(url.searchParams.get('f'), 'json');
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    'subsonic-response': {
                        status: 'ok',
                        nowPlaying: {},
                    },
                }),
            } as Response;
        }) as typeof fetch;
        {
            const res = await navidromeModel.validateCredentials('  https://nav.example.com/sub///  ', ' alice ', 'secret');
            assert.deepStrictEqual(res, {
                ok: true,
                normalizedBaseUrl: 'https://nav.example.com/sub',
            });
        }

        // 9. ViewPresenter.saveAndAuthorize does NOT commit to storage on failed Navidrome check
        const elements: Record<string, MockElement> = {
            'music-source': createMockElement('music-source', 'navidrome'),
            'navidrome-base-url': createMockElement('navidrome-base-url', 'https://nav.example.com/'),
            'navidrome-username': createMockElement('navidrome-username', 'alice'),
            'navidrome-password': createMockElement('navidrome-password', 'bad-pass'),
            'client-id': createMockElement('client-id', ''),
            'client-secret': createMockElement('client-secret', ''),
            'auth-error': createMockElement('auth-error', ''),
            'save-auth': createMockElement('save-auth', ''),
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

        global.fetch = (async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                'subsonic-response': {
                    status: 'failed',
                    error: { message: 'Wrong username or password' },
                },
            }),
        }) as Response) as typeof fetch;

        await viewPresenter.saveAndAuthorize();

        assert.deepStrictEqual(stored, {}, 'Nothing should be committed to storage on failed Navidrome check');
        assert.strictEqual(reloadCount, 0, 'Page should not reload on failed Navidrome check');
        assert.strictEqual(elements['auth-error'].hidden, false);
        assert.strictEqual(elements['auth-error'].textContent, 'Wrong username or password');
        assert.strictEqual(elements['navidrome-username'].getAttribute('aria-invalid'), 'true');
        assert.strictEqual(elements['navidrome-password'].getAttribute('aria-invalid'), 'true');
        assert.strictEqual(elements['navidrome-base-url'].getAttribute('aria-invalid'), 'false');
        assert.strictEqual(elements['save-auth'].disabled, false);
        assert.strictEqual(elements['save-auth'].textContent, 'Save Settings');

        // 10. ViewPresenter.saveAndAuthorize commits to storage and reloads ONLY after valid check
        elements['navidrome-password'].value = 'correct-pass';
        global.fetch = (async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                'subsonic-response': {
                    status: 'ok',
                    nowPlaying: {},
                },
            }),
        }) as Response) as typeof fetch;

        await viewPresenter.saveAndAuthorize();

        assert.deepStrictEqual(stored, {
            music_source: 'navidrome',
            navidrome_base_url: 'https://nav.example.com',
            navidrome_username: 'alice',
            navidrome_password: 'correct-pass',
        });
        assert.strictEqual(reloadCount, 1);
        assert.strictEqual(elements['auth-error'].hidden, true);
        assert.strictEqual(elements['auth-error'].textContent, '');

        // 11. Missing Spotify credentials also do not commit music_source
        const storedSpotify: Record<string, string> = {};
        storage.setItem = async (key: string, value: string) => {
            storedSpotify[key] = value;
        };
        elements['music-source'].value = 'spotify';
        await viewPresenter.saveAndAuthorize();
        assert.deepStrictEqual(storedSpotify, {});
        assert.strictEqual(elements['auth-error'].hidden, false);

        // 12. Navidrome does not expose Jellyfin-style playback control even if a server injects extra fields
        const originalSource = spotifyPresenter.getActiveSource();
        const navStore: Record<string, string> = {
            navidrome_base_url: 'https://nav.example.com',
            navidrome_username: 'alice',
            navidrome_password: 'correct-pass',
        };
        storage.getItem = async (key: string) => navStore[key] ?? null;
        Object.assign(spotifyPresenter, { activeSource: 'navidrome' });
        await navidromeModel.init();
        global.fetch = (async (input: string | URL | Request) => {
            const url = new URL(input.toString());
            if (url.pathname.endsWith('getCoverArt.view')) {
                return { ok: false, status: 404, statusText: 'Not Found' } as Response;
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    'subsonic-response': {
                        status: 'ok',
                        nowPlaying: {
                            entry: [{
                                id: 'song-1',
                                title: 'Test Track',
                                artist: 'Tester',
                                duration: 120,
                                positionMs: 1000,
                                playerName: 'BridgePlayer',
                                sessionId: 'sess-1',
                                canControl: true,
                            }],
                        },
                    },
                }),
            } as Response;
        }) as typeof fetch;
        await navidromeModel.fetchCurrentTrack();
        assert.strictEqual(spotifyPresenter.supportsPlaybackControl(), false);
        assert.strictEqual('supportsControl' in navidromeModel, false);
        Object.assign(spotifyPresenter, { activeSource: originalSource });

        console.log('All Navidrome auth tests passed!');
    } finally {
        global.fetch = originalFetch;
        (global as any).document = originalDocument;
        (global as any).window = originalWindow;
        storage.setItem = originalStorageSetItem;
    }
}

runTests().catch(err => {
    console.error('Navidrome auth tests failed!');
    console.error(err);
    process.exit(1);
});
