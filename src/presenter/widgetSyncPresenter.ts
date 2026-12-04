import { system } from '../capabilities/system';
import type Song from '../model/songModel';

const STORAGE_KEY = 'displayplus_widget_key';
const PUBLISH_URL = 'https://displayplus-widget.oliemanq.dev/v1/publish';
const RETRY_INTERVAL_MS = 30_000;
const MIN_TEXT_BYTES = 512;
const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const encoder = new TextEncoder();

class WidgetSyncPresenter {
    private initialization: Promise<void> | null = null;
    private widgetKey: string | null = null;
    private isPublishing = false;
    private lastAttemptAt = 0;
    private retryAfter = 0;
    private lastSongKey = '';
    private lastAlbumArt: Uint8Array | null = null;

    initialize(): Promise<void> {
        if (!this.initialization) {
            this.initialization = this.loadWidgetKey();
        }
        return this.initialization;
    }

    async publish(song: Song): Promise<void> {
        if (this.initialization) {
            await this.initialization.catch(() => undefined);
        }
        if (!this.widgetKey || this.isPublishing) return;

        const now = Date.now();
        if (now < this.retryAfter) return;

        const songKey = `${song.songID}\u0000${song.title}\u0000${song.artist}`;
        const hasChanged = songKey !== this.lastSongKey
            || song.albumArtRaw !== this.lastAlbumArt;

        if (!hasChanged) return;
        if (now - this.lastAttemptAt < 5_000) return;

        this.isPublishing = true;
        this.lastAttemptAt = now;
        this.retryAfter = now + RETRY_INTERVAL_MS;

        try {
            const response = await fetch(PUBLISH_URL, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${this.widgetKey}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    title: truncateUtf8(song.title),
                    artist: truncateUtf8(song.artist),
                    albumArt: bytesToBase64(song.albumArtRaw),
                }),
            });

            if (!response.ok) {
                throw new Error(`Widget backend returned HTTP ${response.status}`);
            }

            this.lastSongKey = songKey;
            this.lastAlbumArt = song.albumArtRaw;
            this.retryAfter = 0;
        } finally {
            this.isPublishing = false;
        }
    }

    private async loadWidgetKey(): Promise<void> {
        const bridge = await system.getBridge();
        if (!bridge) {
            throw new Error('Even Hub SDK bridge is unavailable');
        }

        const storedKey = await bridge.getLocalStorage(STORAGE_KEY);
        if (KEY_PATTERN.test(storedKey)) {
            this.widgetKey = storedKey;
            return;
        }

        const widgetKey = createWidgetKey();
        const saved = await bridge.setLocalStorage(STORAGE_KEY, widgetKey);
        if (!saved) {
            throw new Error(`Could not save ${STORAGE_KEY} through the Even Hub SDK`);
        }

        this.widgetKey = widgetKey;
    }
}

function createWidgetKey(): string {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function truncateUtf8(value: string): string {
    let result = '';
    let byteLength = 0;

    for (const character of value) {
        const characterLength = encoder.encode(character).length;
        if (byteLength + characterLength > MIN_TEXT_BYTES) break;
        result += character;
        byteLength += characterLength;
    }

    return result;
}

function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
}

const widgetSyncPresenter = new WidgetSyncPresenter();
export default widgetSyncPresenter;
