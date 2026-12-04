import spotifyPresenter from './spotifyPresenter';
import lyricsPresenter from './lyricsPresenter';
import navidromeModel from '../model/navidromeModel';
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

class ViewPresenter {
    private lastSongID: string = ""
    private lastBlobUrl?: string;
    private useNavidromeServerLyrics = true;
    private useCiderServerLyrics = true;
    private isSavingAuth = false;

    constructor() { }

    initListeners() {
        const sourceSelect = document.getElementById('music-source') as HTMLSelectElement | null;
        const spotifyFields = document.getElementById('spotify-auth-fields');
        const navidromeFields = document.getElementById('navidrome-auth-fields');
        const ciderFields = document.getElementById('cider-auth-fields');
        const spotifyInstructions = document.getElementById('spotify-auth-copy');
        const navidromeInstructions = document.getElementById('navidrome-auth-copy');
        const ciderInstructions = document.getElementById('cider-auth-copy');
        const clientList = document.getElementById('navidrome-client-list');
        const serverLyricsToggle = document.getElementById('navidrome-server-lyrics-toggle') as HTMLButtonElement | null;
        const ciderServerLyricsToggle = document.getElementById('cider-server-lyrics-toggle') as HTMLButtonElement | null;
        const miniButtons = document.getElementById('mini-buttons-container');

        const toggleAuthFields = () => {
            const source = sourceSelect?.value || 'spotify';
            if (spotifyFields) spotifyFields.style.display = source === 'spotify' ? 'flex' : 'none';
            if (navidromeFields) navidromeFields.style.display = source === 'navidrome' ? 'flex' : 'none';
            if (ciderFields) ciderFields.style.display = source === 'cider' ? 'flex' : 'none';
            if (spotifyInstructions) spotifyInstructions.style.display = source === 'spotify' ? 'flex' : 'none';
            if (navidromeInstructions) navidromeInstructions.style.display = source === 'navidrome' ? 'flex' : 'none';
            if (ciderInstructions) ciderInstructions.style.display = source === 'cider' ? 'flex' : 'none';
            const clientPicker = document.getElementById('navidrome-client-picker');
            if (clientPicker) clientPicker.style.display = source === 'navidrome' ? 'flex' : 'none';
            const ciderPicker = document.getElementById('cider-lyrics-picker');
            if (ciderPicker) ciderPicker.style.display = source === 'cider' ? 'flex' : 'none';
            if (miniButtons) miniButtons.style.display = source === 'navidrome' ? 'none' : 'flex';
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

        serverLyricsToggle?.addEventListener('click', async () => {
            const previousValue = this.useNavidromeServerLyrics;
            this.useNavidromeServerLyrics = !previousValue;
            serverLyricsToggle.disabled = true;
            this.renderNavidromeServerLyricsToggle();

            try {
                await storage.setItem('navidrome_use_server_lyrics', String(this.useNavidromeServerLyrics));
                await lyricsPresenter.refreshLyrics(spotifyPresenter.currentSong);
            } catch (error) {
                this.useNavidromeServerLyrics = previousValue;
                console.error('Failed to update Navidrome lyric source preference:', error);
            } finally {
                serverLyricsToggle.disabled = false;
                this.renderNavidromeServerLyricsToggle();
            }
        });

        ciderServerLyricsToggle?.addEventListener('click', async () => {
            const previousValue = this.useCiderServerLyrics;
            this.useCiderServerLyrics = !previousValue;
            ciderServerLyricsToggle.disabled = true;
            this.renderCiderServerLyricsToggle();

            try {
                await storage.setItem('cider_use_server_lyrics', String(this.useCiderServerLyrics));
                await lyricsPresenter.refreshLyrics(spotifyPresenter.currentSong);
            } catch (error) {
                this.useCiderServerLyrics = previousValue;
                console.error('Failed to update Cider lyric source preference:', error);
            } finally {
                ciderServerLyricsToggle.disabled = false;
                this.renderCiderServerLyricsToggle();
            }
        });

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
        storage.getItem('spotify_client_id').then(val => {
            const clientIdInput = document.getElementById('client-id') as HTMLInputElement;
            if (clientIdInput && val) {
                clientIdInput.value = val;
            }
        });
        storage.getItem('spotify_client_secret').then(val => {
            const clientSecretInput = document.getElementById('client-secret') as HTMLInputElement;
            if (clientSecretInput && val) {
                clientSecretInput.value = val;
            }
        });
        storage.getItem('navidrome_base_url').then(val => {
            const input = document.getElementById('navidrome-base-url') as HTMLInputElement;
            if (input && val) {
                input.value = val;
            }
        });
        storage.getItem('navidrome_username').then(val => {
            const input = document.getElementById('navidrome-username') as HTMLInputElement;
            if (input && val) {
                input.value = val;
            }
        });
        storage.getItem('navidrome_password').then(val => {
            const input = document.getElementById('navidrome-password') as HTMLInputElement;
            if (input && val) {
                input.value = val;
            }
        });
        storage.getItem('cider_base_url').then(val => {
            const input = document.getElementById('cider-base-url') as HTMLInputElement;
            if (input && val) {
                input.value = val;
            }
        });
        storage.getItem('cider_api_token').then(val => {
            const input = document.getElementById('cider-api-token') as HTMLInputElement;
            if (input && val) {
                input.value = val;
            }
        });
        storage.getItem('music_source').then(val => {
            if (sourceSelect && val) {
                sourceSelect.value = val;
            }
            toggleAuthFields();
        });
        storage.getItem('navidrome_use_server_lyrics').then(val => {
            this.useNavidromeServerLyrics = val !== 'false';
            this.renderNavidromeServerLyricsToggle();
        }).catch(error => {
            console.error('Failed to load Navidrome lyric source preference:', error);
        });
        storage.getItem('cider_use_server_lyrics').then(val => {
            this.useCiderServerLyrics = val !== 'false';
            this.renderCiderServerLyricsToggle();
        }).catch(error => {
            console.error('Failed to load Cider lyric source preference:', error);
        });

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

    private renderNavidromeServerLyricsToggle() {
        const button = document.getElementById('navidrome-server-lyrics-toggle') as HTMLButtonElement | null;
        if (!button) return;

        button.textContent = this.useNavidromeServerLyrics ? 'Server lyrics: On' : 'Server lyrics: Off (Lrcmux)';
        button.setAttribute('aria-pressed', String(this.useNavidromeServerLyrics));
    }

    private renderCiderServerLyricsToggle() {
        const button = document.getElementById('cider-server-lyrics-toggle') as HTMLButtonElement | null;
        if (!button) return;

        button.textContent = this.useCiderServerLyrics ? 'Server lyrics: On' : 'Server lyrics: Off (Lrcmux)';
        button.setAttribute('aria-pressed', String(this.useCiderServerLyrics));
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
                this.setAuthError('Please provide your Cider server URL (for example http://192.168.1.10:10767).', [baseUrlInput]);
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
        await storage.removeItem('cider_base_url');
        await storage.removeItem('cider_api_token');
        await storage.removeItem('cider_use_server_lyrics');
        await storage.removeItem('music_source');
        await storage.removeItem('mini_mode');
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

    renderNavidromeClients() {
        const picker = document.getElementById('navidrome-client-picker');
        const list = document.getElementById('navidrome-client-list');
        if (!picker || !list) {
            return;
        }

        const isNavidrome = spotifyPresenter.getActiveSource() === 'navidrome';
        picker.style.display = isNavidrome ? 'flex' : 'none';
        if (!isNavidrome) {
            list.innerHTML = '';
            return;
        }

        const clients = navidromeModel.getPlaybackClients();
        const selectedClient = navidromeModel.getSelectedPlaybackClient();

        if (clients.length === 0) {
            list.innerHTML = '<p class="navidrome-client-empty">No active Navidrome clients found.</p>';
            return;
        }

        list.innerHTML = clients.map(client => {
            const isSelected = client.clientName === selectedClient;
            return `
                <button class="navidrome-client-card ${isSelected ? 'selected' : ''}" data-client-name="${escapeHtml(client.clientName)}">
                    <span class="navidrome-client-name">${escapeHtml(client.clientName)}</span>
                    <span class="navidrome-client-track">${escapeHtml(client.title)}</span>
                    <span class="navidrome-client-artist">${escapeHtml(client.artist)}</span>
                </button>
            `;
        }).join('');
    }
}

const viewPresenter = new ViewPresenter();
export default viewPresenter;
