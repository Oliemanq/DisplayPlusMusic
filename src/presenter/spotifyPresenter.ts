import spotifyModel, { initSpotify } from '../model/spotifyModel';
import navidromeModel from '../model/navidromeModel';
import jellyfinModel from '../model/jellyfinModel';
import plexModel from '../model/plexModel';
import ciderModel from '../model/ciderModel';
import Song, { song_placeholder } from '../model/songModel';
import { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk';
import { storage } from '../utils/storage';
import type { MusicSource } from '../model/musicSource';

class SpotifyPresenter {
    currentSong: Song = song_placeholder;
    nextSong?: Song;
    private activeSource: MusicSource = 'spotify';
    private controlQueue: Promise<void> = Promise.resolve();
    isMiniMode = false;
    enablePlaybackControls = true;
    onModeChanged?: () => void;

    async pollSingle() {
        try {
            if (this.activeSource === 'navidrome') {
                this.currentSong = await navidromeModel.fetchCurrentTrack();
                this.nextSong = await navidromeModel.fetchNextTrack();
                return;
            }

            if (this.activeSource === 'jellyfin') {
                this.currentSong = await jellyfinModel.fetchCurrentTrack();
                this.nextSong = await jellyfinModel.fetchNextTrack();
                return;
            }

            if (this.activeSource === 'plex') {
                this.currentSong = await plexModel.fetchCurrentTrack();
                this.nextSong = await plexModel.fetchNextTrack();
                return;
            }

            if (this.activeSource === 'cider') {
                this.currentSong = await ciderModel.fetchCurrentTrack();
                this.nextSong = await ciderModel.fetchNextTrack();
                return;
            }

            this.currentSong = await spotifyModel.fetchCurrentTrack();
            this.nextSong = await spotifyModel.fetchNextTrack();
        } catch (e) {
            console.error('[SpotifyPresenter] pollSingle error:', e);
        }
    }

    async toggleMiniMode() {
        this.isMiniMode = !this.isMiniMode;
        await storage.setItem('mini_mode', String(this.isMiniMode));
        if (this.onModeChanged) this.onModeChanged();
    }

    async togglePlaybackControls() {
        if (!this.supportsPlaybackControl()) {
            return;
        }
        this.enablePlaybackControls = !this.enablePlaybackControls;
        await storage.setItem('enable_playback_controls', String(this.enablePlaybackControls));
        if (this.onModeChanged) this.onModeChanged();
    }

    async fetchCurrentSong(): Promise<Song> {
        if (this.activeSource === 'navidrome') {
            return navidromeModel.fetchCurrentTrack();
        }
        if (this.activeSource === 'jellyfin') {
            return jellyfinModel.fetchCurrentTrack();
        }
        if (this.activeSource === 'plex') {
            return plexModel.fetchCurrentTrack();
        }
        if (this.activeSource === 'cider') {
            return ciderModel.fetchCurrentTrack();
        }
        return spotifyModel.fetchCurrentTrack();
    }

    getActiveSource(): MusicSource {
        return this.activeSource;
    }

    async initActiveSource(): Promise<void> {
        const storedSource = (await storage.getItem('music_source')) as MusicSource | null;
        this.activeSource = storedSource ?? 'spotify';

        const storedMiniMode = await storage.getItem('mini_mode');
        this.isMiniMode = storedMiniMode === 'true';

        const storedPlaybackControls = await storage.getItem('enable_playback_controls');
        this.enablePlaybackControls = storedPlaybackControls !== 'false';

        if (this.activeSource === 'navidrome') {
            await navidromeModel.init();
            return;
        }

        if (this.activeSource === 'jellyfin') {
            await jellyfinModel.init();
            return;
        }

        if (this.activeSource === 'plex') {
            await plexModel.init();
            return;
        }

        if (this.activeSource === 'cider') {
            await ciderModel.init();
            return;
        }

        await initSpotify();
    }

    async startAuth(token: string) {
        const bridge = await waitForEvenAppBridge();
        bridge.setLocalStorage('spotify_refresh_token', token);
        initSpotify();
    }

    private queueControl(action: () => Promise<void>): void {
        this.controlQueue = this.controlQueue
            .then(action)
            .catch(error => console.error('[SpotifyPresenter] playback control error:', error));
    }

    /** True when the CURRENTLY SELECTED player can be driven — per player, not per source. */
    supportsPlaybackControl(): boolean {
        if (this.activeSource === 'navidrome') return false;
        if (this.activeSource === 'jellyfin') return jellyfinModel.supportsControl();
        if (this.activeSource === 'plex') return plexModel.supportsControl();
        if (this.activeSource === 'cider') return ciderModel.supportsControl();
        return true;
    }

    song_pauseplay(): void {
        this.queueControl(async () => {
            if (this.activeSource === 'navidrome') {
                await navidromeModel.song_Pause();
                return;
            }

            if (this.activeSource === 'jellyfin') {
                if (this.currentSong?.isPlaying) {
                    await jellyfinModel.song_Pause();
                } else {
                    await jellyfinModel.song_Play();
                }
                return;
            }

            if (this.activeSource === 'plex') {
                if (this.currentSong?.isPlaying) {
                    await plexModel.song_Pause();
                } else {
                    await plexModel.song_Play();
                }
                return;
            }

            if (this.activeSource === 'cider') {
                if (this.currentSong?.isPlaying) {
                    await ciderModel.song_Pause();
                } else {
                    await ciderModel.song_Play();
                }
                return;
            }

            if (this.currentSong?.isPlaying) {
                await spotifyModel.song_Pause();
            } else {
                await spotifyModel.song_Play();
            }
        });
    }

    song_back(): void {
        this.queueControl(() => {
            if (this.activeSource === 'navidrome') return navidromeModel.song_Back();
            if (this.activeSource === 'jellyfin') return jellyfinModel.song_Back();
            if (this.activeSource === 'plex') return plexModel.song_Back();
            if (this.activeSource === 'cider') return ciderModel.song_Back();
            return spotifyModel.song_Back();
        });
    }

    song_forward(): void {
        this.queueControl(() => {
            if (this.activeSource === 'navidrome') return navidromeModel.song_Forward();
            if (this.activeSource === 'jellyfin') return jellyfinModel.song_Forward();
            if (this.activeSource === 'plex') return plexModel.song_Forward();
            if (this.activeSource === 'cider') return ciderModel.song_Forward();
            return spotifyModel.song_Forward();
        });
    }

    async setNavidromeClient(clientName: string) {
        if (this.activeSource !== 'navidrome') {
            return;
        }

        await navidromeModel.setSelectedPlaybackClient(clientName);
        this.currentSong = await navidromeModel.fetchCurrentTrack();
    }

    async setJellyfinClient(clientId: string) {
        if (this.activeSource !== 'jellyfin') {
            return;
        }

        await jellyfinModel.setSelectedPlaybackClient(clientId);
        this.currentSong = await jellyfinModel.fetchCurrentTrack();
    }

    async setPlexClient(clientId: string) {
        if (this.activeSource !== 'plex') {
            return;
        }

        await plexModel.setSelectedPlaybackClient(clientId);
        this.currentSong = await plexModel.fetchCurrentTrack();
    }
}

const spotifyPresenter = new SpotifyPresenter();
export default spotifyPresenter;