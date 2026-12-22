import spotifyPresenter from './spotifyPresenter';
import lyricsPresenter from './lyricsPresenter';
import navidromeModel from '../model/navidromeModel';
import jellyfinModel from '../model/jellyfinModel';
import plexModel from '../model/plexModel';
import ciderModel from '../model/ciderModel';
import { storage } from '../utils/storage';
import spotifyAuthModel from '../model/spotifyAuthModel';
import Song from '../model/songModel';
import { formatTime } from '../Scripts/formatTime';
import playbackOffsetModel, { OFFSET_STEP_MS } from '../model/playbackOffsetModel';
import type { MusicSource } from '../model/musicSource';

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

type ClientCardItem = {
    key: string;
    datasetAttr: 'clientName' | 'clientId';
    clientName: string;
    title: string;
    subtitle: string;
};

class ViewPresenter {
    private lastSongID: string = ""
    private lastBlobUrl?: string;
    private useNavidromeServerLyrics = true;
    private useJellyfinServerLyrics = true;
    private usePlexServerLyrics = true;
    private useCiderServerLyrics = true;
    private isSavingAuth = false;

    constructor() { }

    initListeners() {
        const sourceSelect = document.getElementById('music-source') as HTMLSelectElement | null;
        const spotifyFields = document.getElementById('spotify-auth-fields');
        const navidromeFields = document.getElementById('navidrome-auth-fields');
        const jellyfinFields = document.getElementById('jellyfin-auth-fields');
        const plexFields = document.getElementById('plex-auth-fields');
        const ciderFields = document.getElementById('cider-auth-fields');
        const spotifyInstructions = document.getElementById('spotify-auth-copy');
        const navidromeInstructions = document.getElementById('navidrome-auth-copy');
        const jellyfinInstructions = document.getElementById('jellyfin-auth-copy');
        const plexInstructions = document.getElementById('plex-auth-copy');
        const ciderInstructions = document.getElementById('cider-auth-copy');
        const clientList = document.getElementById('navidrome-client-list');
        const jellyfinClientList = document.getElementById('jellyfin-client-list');
        const plexClientList = document.getElementById('plex-client-list');
        const serverLyricsToggle = document.getElementById('navidrome-server-lyrics-toggle') as HTMLButtonElement | null;
        const jellyfinServerLyricsToggle = document.getElementById('jellyfin-server-lyrics-toggle') as HTMLButtonElement | null;
        const plexServerLyricsToggle = document.getElementById('plex-server-lyrics-toggle') as HTMLButtonElement | null;
        const ciderServerLyricsToggle = document.getElementById('cider-server-lyrics-toggle') as HTMLButtonElement | null;
        const miniButtons = document.getElementById('mini-buttons-container');

        const toggleAuthFields = () => {
            const source = sourceSelect?.value || 'spotify';
            if (spotifyFields) spotifyFields.style.display = source === 'spotify' ? 'flex' : 'none';
            if (navidromeFields) navidromeFields.style.display = source === 'navidrome' ? 'flex' : 'none';
            if (jellyfinFields) jellyfinFields.style.display = source === 'jellyfin' ? 'flex' : 'none';
            if (plexFields) plexFields.style.display = source === 'plex' ? 'flex' : 'none';
            if (ciderFields) ciderFields.style.display = source === 'cider' ? 'flex' : 'none';
            if (spotifyInstructions) spotifyInstructions.style.display = source === 'spotify' ? 'flex' : 'none';
            if (navidromeInstructions) navidromeInstructions.style.display = source === 'navidrome' ? 'flex' : 'none';
            if (jellyfinInstructions) jellyfinInstructions.style.display = source === 'jellyfin' ? 'flex' : 'none';
            if (plexInstructions) plexInstructions.style.display = source === 'plex' ? 'flex' : 'none';
            if (ciderInstructions) ciderInstructions.style.display = source === 'cider' ? 'flex' : 'none';
            const clientPicker = document.getElementById('navidrome-client-picker');
            if (clientPicker) clientPicker.style.display = source === 'navidrome' ? 'flex' : 'none';
            const jellyfinPicker = document.getElementById('jellyfin-client-picker');
            if (jellyfinPicker) jellyfinPicker.style.display = source === 'jellyfin' ? 'flex' : 'none';
            const plexPicker = document.getElementById('plex-client-picker');
            if (plexPicker) plexPicker.style.display = source === 'plex' ? 'flex' : 'none';
            const ciderPicker = document.getElementById('cider-lyrics-picker');
            if (ciderPicker) ciderPicker.style.display = source === 'cider' ? 'flex' : 'none';
            if (miniButtons) {
                if (source === 'navidrome') {
                    miniButtons.style.display = 'none';
                } else if (source === 'jellyfin' && spotifyPresenter.getActiveSource() === 'jellyfin') {
                    miniButtons.style.display = jellyfinModel.supportsControl() ? 'flex' : 'none';
                } else if (source === 'plex' && spotifyPresenter.getActiveSource() === 'plex') {
                    miniButtons.style.display = plexModel.supportsControl() ? 'flex' : 'none';
                } else {
                    miniButtons.style.display = 'flex';
                }
            }
            this.setAuthError(null);
        };

        sourceSelect?.addEventListener('change', toggleAuthFields);

        // Media Controls
        document.getElementById('skip-track')?.addEventListener('click', () => {
            this.forwardTrack();
        });
        document.getElementById('play-pause')?.addEventListener('click', () => {
            this.playPauseTrack();
        });
        document.getElementById('previous-track')?.addEventListener('click', () => {
            this.backTrack();
        });

        document.getElementById('offset-decrease')?.addEventListener('click', () => {
            this.adjustPlaybackOffset(-OFFSET_STEP_MS);
        });
        document.getElementById('offset-increase')?.addEventListener('click', () => {
            this.adjustPlaybackOffset(OFFSET_STEP_MS);
        });
        document.getElementById('playback-offset-value')?.addEventListener('click', () => {
            this.setPlaybackOffset(0);
        });

        playbackOffsetModel.init().then(() => this.renderPlaybackOffset());

        clientList?.addEventListener('click', async (event) => {
            const target = event.target as HTMLElement;
            const button = target.closest('button[data-client-name]') as HTMLButtonElement | null;
            const clientName = button?.dataset.clientName;
            if (!clientName) {
                return;
            }

            await spotifyPresenter.setNavidromeClient(clientName);
            this.renderNavidromeClients();
        });

        jellyfinClientList?.addEventListener('click', async (event) => {
            const target = event.target as HTMLElement;
            const button = target.closest('button[data-client-id]') as HTMLButtonElement | null;
            const clientId = button?.dataset.clientId;
            if (!clientId) {
                return;
            }

            await spotifyPresenter.setJellyfinClient(clientId);
            await this.updateHTML(spotifyPresenter.currentSong);
        });

        plexClientList?.addEventListener('click', async (event) => {
            const target = event.target as HTMLElement;
            const button = target.closest('button[data-client-id]') as HTMLButtonElement | null;
            const clientId = button?.dataset.clientId;
            if (!clientId) {
                return;
            }

            await spotifyPresenter.setPlexClient(clientId);
            await this.updateHTML(spotifyPresenter.currentSong);
        });

        this.bindServerLyricsToggle(
            serverLyricsToggle,
            'navidrome_use_server_lyrics',
            () => this.useNavidromeServerLyrics,
            value => { this.useNavidromeServerLyrics = value; },
            'Navidrome',
        );
        this.bindServerLyricsToggle(
            jellyfinServerLyricsToggle,
            'jellyfin_use_server_lyrics',
            () => this.useJellyfinServerLyrics,
            value => { this.useJellyfinServerLyrics = value; },
            'Jellyfin',
        );
        this.bindServerLyricsToggle(
            plexServerLyricsToggle,
            'plex_use_server_lyrics',
            () => this.usePlexServerLyrics,
            value => { this.usePlexServerLyrics = value; },
            'Plex',
        );
        this.bindServerLyricsToggle(
            ciderServerLyricsToggle,
            'cider_use_server_lyrics',
            () => this.useCiderServerLyrics,
            value => { this.useCiderServerLyrics = value; },
            'Cider',
        );

        // Auth Controls
        document.getElementById('save-auth')?.addEventListener('click', async () => {
            this.saveAndAuthorize();
        });
        document.getElementById('clear-local-refresh-token')?.addEventListener('click', async () => {
            this.clearLocalStorage();
        });

        for (const id of [
            'client-id',
            'client-secret',
            'navidrome-base-url',
            'navidrome-username',
            'navidrome-password',
            'jellyfin-base-url',
            'jellyfin-username',
            'jellyfin-password',
            'plex-base-url',
            'plex-token',
            'cider-base-url',
            'cider-api-token',
        ]) {
            const input = document.getElementById(id) as HTMLInputElement | null;
            input?.addEventListener('input', () => {
                this.clearFieldError(input);
            });
            input?.addEventListener('keydown', (event: KeyboardEvent) => {
                if (event.key === 'Enter' && !event.isComposing) {
                    event.preventDefault();
                    this.saveAndAuthorize();
                }
            });
        }

        // Load saved auth data into inputs
        const inputMappings: Array<[string, string]> = [
            ['spotify_client_id', 'client-id'],
            ['spotify_client_secret', 'client-secret'],
            ['navidrome_base_url', 'navidrome-base-url'],
            ['navidrome_username', 'navidrome-username'],
            ['navidrome_password', 'navidrome-password'],
            ['jellyfin_base_url', 'jellyfin-base-url'],
            ['jellyfin_username', 'jellyfin-username'],
            ['plex_base_url', 'plex-base-url'],
            ['plex_token', 'plex-token'],
            ['cider_base_url', 'cider-base-url'],
            ['cider_api_token', 'cider-api-token'],
        ];
        for (const [storageKey, inputId] of inputMappings) {
            storage.getItem(storageKey).then(val => {
                const input = document.getElementById(inputId) as HTMLInputElement | null;
                if (input && val) {
                    input.value = val;
                }
            });
        }

        storage.getItem('music_source').then(val => {
            if (sourceSelect && val) {
                sourceSelect.value = val;
            }
            toggleAuthFields();
        });

        this.loadServerLyricsToggle(
            'navidrome_use_server_lyrics',
            'navidrome-server-lyrics-toggle',
            value => { this.useNavidromeServerLyrics = value; },
            'Navidrome',
        );
        this.loadServerLyricsToggle(
            'jellyfin_use_server_lyrics',
            'jellyfin-server-lyrics-toggle',
            value => { this.useJellyfinServerLyrics = value; },
            'Jellyfin',
        );
        this.loadServerLyricsToggle(
            'plex_use_server_lyrics',
            'plex-server-lyrics-toggle',
            value => { this.usePlexServerLyrics = value; },
            'Plex',
        );
        this.loadServerLyricsToggle(
            'cider_use_server_lyrics',
            'cider-server-lyrics-toggle',
            value => { this.useCiderServerLyrics = value; },
            'Cider',
        );

        // Make popup links copyable
        document.querySelectorAll('.popup-link').forEach(link => {
            link.addEventListener('click', async (e) => {
                const target = e.target as HTMLElement;
                const textToCopy = target.innerText.trim();
                const originalText = textToCopy;

                try {
                    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
                        await navigator.clipboard.writeText(textToCopy);
                    } else {
                        // Fallback for HTTP / non-secure contexts
                        const textArea = document.createElement("textarea");
                        textArea.value = textToCopy;
                        document.body.appendChild(textArea);
                        textArea.focus();
                        textArea.select();
                        document.execCommand('copy');
                        document.body.removeChild(textArea);
                    }

                    target.innerText = "Copied!";
                    setTimeout(() => {
                        target.innerText = originalText;
                    }, 1000);
                } catch (err) {
                    console.error('Failed to copy', err);
                }
            });
        });
    }

    private bindServerLyricsToggle(
        button: HTMLButtonElement | null,
        storageKey: string,
        getValue: () => boolean,
        setValue: (value: boolean) => void,
        sourceLabel: string,
    ) {
        button?.addEventListener('click', async () => {
            const previousValue = getValue();
            const nextValue = !previousValue;
            setValue(nextValue);
            button.disabled = true;
            this.renderServerLyricsToggle(button.id, nextValue);

            try {
                await storage.setItem(storageKey, String(nextValue));
                await lyricsPresenter.refreshLyrics(spotifyPresenter.currentSong);
            } catch (error) {
                setValue(previousValue);
                console.error(`Failed to update ${sourceLabel} lyric source preference:`, error);
            } finally {
                button.disabled = false;
                this.renderServerLyricsToggle(button.id, getValue());
            }
        });
    }

    private loadServerLyricsToggle(
        storageKey: string,
        buttonId: string,
        setValue: (value: boolean) => void,
        sourceLabel: string,
    ) {
        storage.getItem(storageKey).then(val => {
            const enabled = val !== 'false';
            setValue(enabled);
            this.renderServerLyricsToggle(buttonId, enabled);
        }).catch(error => {
            console.error(`Failed to load ${sourceLabel} lyric source preference:`, error);
        });
    }

    private renderServerLyricsToggle(buttonId: string, enabled: boolean) {
        const button = document.getElementById(buttonId) as HTMLButtonElement | null;
        if (!button) return;

        button.textContent = enabled ? 'Server lyrics: On' : 'Server lyrics: Off (Lrcmux)';
        button.setAttribute('aria-pressed', String(enabled));
    }

    async adjustPlaybackOffset(deltaMs: number) {
        await playbackOffsetModel.adjust(deltaMs);
        this.renderPlaybackOffset();
    }
    async setPlaybackOffset(ms: number) {
        await playbackOffsetModel.set(ms);
        this.renderPlaybackOffset();
    }

    renderPlaybackOffset() {
        const el = document.getElementById('playback-offset-value');
        if (!el) return;
        const offsetMs = playbackOffsetModel.getOffsetMs();
        el.textContent = `${offsetMs > 0 ? '+' : ''}${offsetMs}ms`;
    }

    forwardTrack() {
        spotifyPresenter.song_forward();
    }
    playPauseTrack() {
        spotifyPresenter.song_pauseplay();
    }
    backTrack() {
        spotifyPresenter.song_back();
    }

    private getAuthInputs(): Array<HTMLInputElement | null> {
        return [
            'client-id',
            'client-secret',
            'navidrome-base-url',
            'navidrome-username',
            'navidrome-password',
            'jellyfin-base-url',
            'jellyfin-username',
            'jellyfin-password',
            'plex-base-url',
            'plex-token',
            'cider-base-url',
            'cider-api-token',
        ].map(id => document.getElementById(id) as HTMLInputElement | null);
    }

    private clearFieldError(input: HTMLInputElement | null) {
        if (!input) return;
        this.setAuthError(null);
    }

    private setAuthError(message: string | null, invalidInputs: Array<HTMLInputElement | null> = []) {
        const errorEl = document.getElementById('auth-error');
        for (const input of this.getAuthInputs()) {
            if (!input) continue;
            input.setAttribute('aria-invalid', 'false');
            input.removeAttribute('aria-describedby');
        }

        if (!message) {
            if (errorEl) {
                errorEl.textContent = '';
                errorEl.hidden = true;
            }
            return;
        }

        const targets = invalidInputs.filter((input): input is HTMLInputElement => Boolean(input));
        for (const input of targets) {
            input.setAttribute('aria-invalid', 'true');
            input.setAttribute('aria-describedby', 'auth-error');
        }

        if (errorEl) {
            errorEl.textContent = message;
            errorEl.hidden = false;
        }

        targets[0]?.focus();
    }

    private setSaveButtonPending(pending: boolean, label = 'Save Settings') {
        const saveButton = document.getElementById('save-auth') as HTMLButtonElement | null;
        if (!saveButton) return;
        saveButton.disabled = pending;
        saveButton.textContent = label;
        saveButton.setAttribute('aria-busy', String(pending));
    }

    async saveAndAuthorize() {
        if (this.isSavingAuth) {
            return;
        }

        const selectedSource = ((document.getElementById('music-source') as HTMLSelectElement | null)?.value || 'spotify') as MusicSource;

        if (selectedSource === 'cider') {
            const baseUrlInput = document.getElementById('cider-base-url') as HTMLInputElement | null;
            const tokenInput = document.getElementById('cider-api-token') as HTMLInputElement | null;

            const baseUrl = baseUrlInput?.value.trim() ?? '';
            const apiToken = tokenInput?.value.trim() ?? '';

            if (!baseUrl) {
                this.setAuthError('Please provide your Cider server URL (for example pc.tailnet.ts.net).', [baseUrlInput]);
                return;
            }

            this.isSavingAuth = true;
            this.setAuthError(null);
            this.setSaveButtonPending(true, 'Checking connection...');

            try {
                const validation = await ciderModel.validateCredentials(baseUrl, apiToken);
                if (!validation.ok) {
                    const invalidInputs = validation.invalidField === 'url'
                        ? [baseUrlInput]
                        : validation.invalidField === 'token'
                            ? [tokenInput]
                            : [baseUrlInput, tokenInput];
                    this.setAuthError(validation.error, invalidInputs);
                    return;
                }

                await storage.setItem('music_source', 'cider');
                await storage.setItem('cider_base_url', validation.normalizedBaseUrl);
                await storage.setItem('cider_api_token', apiToken);

                window.location.reload();
                return;
            } finally {
                this.isSavingAuth = false;
                this.setSaveButtonPending(false, 'Save Settings');
            }
        }

        if (selectedSource === 'jellyfin') {
            const baseUrlInput = document.getElementById('jellyfin-base-url') as HTMLInputElement | null;
            const usernameInput = document.getElementById('jellyfin-username') as HTMLInputElement | null;
            const passwordInput = document.getElementById('jellyfin-password') as HTMLInputElement | null;

            const baseUrl = baseUrlInput?.value.trim() ?? '';
            const username = usernameInput?.value.trim() ?? '';
            const password = passwordInput?.value ?? '';

            if (!baseUrl || !username) {
                const missingInputs = [
                    !baseUrl ? baseUrlInput : null,
                    !username ? usernameInput : null,
                    !baseUrl && !username && !password ? passwordInput : null,
                ];
                this.setAuthError('Please provide Jellyfin server URL and username.', missingInputs);
                return;
            }

            this.isSavingAuth = true;
            this.setAuthError(null);
            this.setSaveButtonPending(true, 'Checking connection...');

            try {
                const validation = await jellyfinModel.validateCredentials(baseUrl, username, password);
                if (!validation.ok) {
                    const invalidInputs = validation.invalidField === 'url'
                        ? [baseUrlInput]
                        : validation.invalidField === 'credentials'
                            ? [usernameInput, passwordInput]
                            : [baseUrlInput, usernameInput, passwordInput];
                    this.setAuthError(validation.error, invalidInputs);
                    return;
                }

                await storage.setItem('music_source', 'jellyfin');
                await storage.setItem('jellyfin_base_url', validation.normalizedBaseUrl);
                await storage.setItem('jellyfin_access_token', validation.accessToken);
                await storage.setItem('jellyfin_user_id', validation.userId);
                await storage.setItem('jellyfin_username', username);
                await storage.setItem('jellyfin_device_id', validation.deviceId);

                window.location.reload();
                return;
            } finally {
                this.isSavingAuth = false;
                this.setSaveButtonPending(false, 'Save Settings');
            }
        }

        if (selectedSource === 'plex') {
            const baseUrlInput = document.getElementById('plex-base-url') as HTMLInputElement | null;
            const tokenInput = document.getElementById('plex-token') as HTMLInputElement | null;

            const baseUrl = baseUrlInput?.value.trim() ?? '';
            const token = tokenInput?.value.trim() ?? '';

            if (!baseUrl || !token) {
                const missingInputs = [
                    !baseUrl ? baseUrlInput : null,
                    !token ? tokenInput : null,
                ];
                this.setAuthError('Please provide your Plex server URL and X-Plex-Token.', missingInputs);
                return;
            }

            this.isSavingAuth = true;
            this.setAuthError(null);
            this.setSaveButtonPending(true, 'Checking connection...');

            try {
                const validation = await plexModel.validateCredentials(baseUrl, token);
                if (!validation.ok) {
                    const invalidInputs = validation.invalidField === 'url'
                        ? [baseUrlInput]
                        : validation.invalidField === 'token'
                            ? [tokenInput]
                            : [baseUrlInput, tokenInput];
                    this.setAuthError(validation.error, invalidInputs);
                    return;
                }

                await storage.setItem('music_source', 'plex');
                await storage.setItem('plex_base_url', validation.normalizedBaseUrl);
                await storage.setItem('plex_token', validation.token);
                await storage.setItem('plex_client_identifier', validation.clientId);

                window.location.reload();
                return;
            } finally {
                this.isSavingAuth = false;
                this.setSaveButtonPending(false, 'Save Settings');
            }
        }

        if (selectedSource === 'navidrome') {
            const baseUrlInput = document.getElementById('navidrome-base-url') as HTMLInputElement | null;
            const usernameInput = document.getElementById('navidrome-username') as HTMLInputElement | null;
            const passwordInput = document.getElementById('navidrome-password') as HTMLInputElement | null;

            const baseUrl = baseUrlInput?.value.trim() ?? '';
            const username = usernameInput?.value.trim() ?? '';
            const password = passwordInput?.value ?? '';

            if (!baseUrl || !username || !password) {
                const missingInputs = [
                    !baseUrl ? baseUrlInput : null,
                    !username ? usernameInput : null,
                    !password ? passwordInput : null,
                ];
                this.setAuthError('Please provide Navidrome server URL, username, and password.', missingInputs);
                return;
            }

            this.isSavingAuth = true;
            this.setAuthError(null);
            this.setSaveButtonPending(true, 'Checking connection...');

            try {
                const validation = await navidromeModel.validateCredentials(baseUrl, username, password);
                if (!validation.ok) {
                    const invalidInputs = validation.invalidField === 'url'
                        ? [baseUrlInput]
                        : validation.invalidField === 'credentials'
                            ? [usernameInput, passwordInput]
                            : [baseUrlInput, usernameInput, passwordInput];
                    this.setAuthError(validation.error, invalidInputs);
                    return;
                }

                await storage.setItem('music_source', 'navidrome');
                await storage.setItem('navidrome_base_url', validation.normalizedBaseUrl);
                await storage.setItem('navidrome_username', username);
                await storage.setItem('navidrome_password', password);

                window.location.reload();
                return;
            } finally {
                this.isSavingAuth = false;
                this.setSaveButtonPending(false, 'Save Settings');
            }
        }

        const clientIdInput = document.getElementById('client-id') as HTMLInputElement | null;
        const clientSecretInput = document.getElementById('client-secret') as HTMLInputElement | null;
        const clientId = clientIdInput?.value.trim() ?? '';
        const clientSecret = clientSecretInput?.value.trim() ?? '';

        if (!clientId || !clientSecret) {
            const missingInputs = [
                !clientId ? clientIdInput : null,
                !clientSecret ? clientSecretInput : null,
            ];
            this.setAuthError('Please provide both Client ID and Client Secret.', missingInputs);
            return;
        }

        this.setAuthError(null);
        await storage.setItem('music_source', 'spotify');
        await storage.setItem('spotify_client_id', clientId);
        await storage.setItem('spotify_client_secret', clientSecret);

        await spotifyAuthModel.generateAuthUrl(clientId);
    }

    async clearLocalStorage() {
        console.log("Started clear");
        await storage.removeItem('spotify_refresh_token');
        await storage.removeItem('spotify_access_token');
        await storage.removeItem('spotify_client_id');
        await storage.removeItem('spotify_client_secret');
        await storage.removeItem('spotify_auth_state');
        await storage.removeItem('navidrome_base_url');
        await storage.removeItem('navidrome_username');
        await storage.removeItem('navidrome_password');
        await storage.removeItem('navidrome_selected_client');
        await storage.removeItem('navidrome_use_server_lyrics');
        await storage.removeItem('jellyfin_base_url');
        await storage.removeItem('jellyfin_access_token');
        await storage.removeItem('jellyfin_user_id');
        await storage.removeItem('jellyfin_username');
        await storage.removeItem('jellyfin_device_id');
        await storage.removeItem('jellyfin_selected_client');
        await storage.removeItem('jellyfin_use_server_lyrics');
        await storage.removeItem('plex_base_url');
        await storage.removeItem('plex_token');
        await storage.removeItem('plex_client_identifier');
        await storage.removeItem('plex_selected_client');
        await storage.removeItem('plex_use_server_lyrics');
        await storage.removeItem('cider_base_url');
        await storage.removeItem('cider_api_token');
        await storage.removeItem('cider_use_server_lyrics');
        await storage.removeItem('music_source');
        await storage.removeItem('mini_mode');
        await storage.removeItem('enable_playback_controls');
        console.log("Spotify session cleared!");
        window.location.reload();
    }

    async updateHTML(song: Song) {
        try {
            const setText = (id: string, val: string) => {
                const el = document.getElementById(id);
                if (el) el.textContent = val;
            };
            setText('song-name', song.title);
            setText('song-artist', song.artist);
            setText('song-album', song.album);
            setText('song-current-time', formatTime(song.progressSeconds));
            setText('song-total-time', `${formatTime(song.durationSeconds)}`);
            this.renderNavidromeClients();
            this.renderJellyfinClients();
            this.renderPlexClients();
            this.renderCiderLyricsPicker();

            if (song.songID !== this.lastSongID) {
                const imgElement = document.getElementById('album-art') as HTMLImageElement;
                if (imgElement && song.albumArtColor?.length > 0) {
                    if (this.lastBlobUrl) URL.revokeObjectURL(this.lastBlobUrl);
                    const blob = new Blob([song.albumArtColor] as BlobPart[], { type: 'image/png' });
                    this.lastBlobUrl = URL.createObjectURL(blob);
                    imgElement.src = this.lastBlobUrl;
                    this.lastSongID = song.songID;
                }
            }
        } catch (e) {
            console.error("[viewPresenter] updateHTML threw:", e);
        }
    }

    renderCiderLyricsPicker() {
        const picker = document.getElementById('cider-lyrics-picker');
        if (!picker) {
            return;
        }
        picker.style.display = spotifyPresenter.getActiveSource() === 'cider' ? 'flex' : 'none';
    }

    private renderClientPicker(config: {
        pickerId: string;
        listId: string;
        isActive: boolean;
        emptyText: string;
        selectedKey: string;
        clients: ClientCardItem[];
    }) {
        const picker = document.getElementById(config.pickerId);
        const list = document.getElementById(config.listId);
        if (!picker || !list) {
            return;
        }

        picker.style.display = config.isActive ? 'flex' : 'none';
        if (!config.isActive) {
            list.innerHTML = '';
            return;
        }

        if (config.clients.length === 0) {
            list.innerHTML = `<p class="navidrome-client-empty">${escapeHtml(config.emptyText)}</p>`;
            return;
        }

        list.innerHTML = config.clients.map(client => {
            const isSelected = client.key === config.selectedKey;
            const attrName = client.datasetAttr === 'clientId' ? 'data-client-id' : 'data-client-name';
            return `
                <button type="button" class="navidrome-client-card ${isSelected ? 'selected' : ''}" aria-pressed="${isSelected}" ${attrName}="${escapeHtml(client.key)}">
                    <span class="navidrome-client-name">${escapeHtml(client.clientName)}</span>
                    <span class="navidrome-client-track">${escapeHtml(client.title)}</span>
                    <span class="navidrome-client-artist">${escapeHtml(client.subtitle)}</span>
                </button>
            `;
        }).join('');
    }

    renderNavidromeClients() {
        const clients = navidromeModel.getPlaybackClients();
        this.renderClientPicker({
            pickerId: 'navidrome-client-picker',
            listId: 'navidrome-client-list',
            isActive: spotifyPresenter.getActiveSource() === 'navidrome',
            emptyText: 'No active Navidrome clients found.',
            selectedKey: navidromeModel.getSelectedPlaybackClient(),
            clients: clients.map(client => ({
                key: client.clientName,
                datasetAttr: 'clientName',
                clientName: client.clientName,
                title: client.title,
                subtitle: client.artist,
            })),
        });
    }

    private renderControllableClients(config: {
        source: MusicSource;
        pickerId: string;
        listId: string;
        emptyText: string;
        selectedKey: string;
        supportsControl: boolean;
        clients: Array<{
            clientId: string;
            clientName: string;
            title: string;
            artist: string;
            canControl: boolean;
        }>;
    }) {
        const isActive = spotifyPresenter.getActiveSource() === config.source;
        this.renderClientPicker({
            pickerId: config.pickerId,
            listId: config.listId,
            isActive,
            emptyText: config.emptyText,
            selectedKey: config.selectedKey,
            clients: config.clients.map(client => ({
                key: client.clientId,
                datasetAttr: 'clientId',
                clientName: client.clientName,
                title: client.title,
                subtitle: client.canControl ? client.artist : `${client.artist} · Read-only`,
            })),
        });

        if (isActive) {
            const miniButtons = document.getElementById('mini-buttons-container');
            if (miniButtons) {
                miniButtons.style.display = config.supportsControl ? 'flex' : 'none';
            }
        }
    }

    renderJellyfinClients() {
        this.renderControllableClients({
            source: 'jellyfin',
            pickerId: 'jellyfin-client-picker',
            listId: 'jellyfin-client-list',
            emptyText: 'No active Jellyfin clients found.',
            selectedKey: jellyfinModel.getSelectedPlaybackClient(),
            supportsControl: jellyfinModel.supportsControl(),
            clients: jellyfinModel.getPlaybackClients(),
        });
    }

    renderPlexClients() {
        this.renderControllableClients({
            source: 'plex',
            pickerId: 'plex-client-picker',
            listId: 'plex-client-list',
            emptyText: 'No active Plex clients found.',
            selectedKey: plexModel.getSelectedPlaybackClient(),
            supportsControl: plexModel.supportsControl(),
            clients: plexModel.getPlaybackClients(),
        });
    }
}

const viewPresenter = new ViewPresenter();
export default viewPresenter;
