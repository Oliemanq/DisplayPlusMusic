import spotifyModel, { initSpotify } from '../model/spotifyModel';
import navidromeModel from '../model/navidromeModel';
import jellyfinModel, { type JellyfinPlaybackClient } from '../model/jellyfinModel';
import plexModel, { type PlexPlaybackClient } from '../model/plexModel';
import ciderModel from '../model/ciderModel';
import Song from '../model/songModel';
import { storage } from '../utils/storage';
import type { MusicSource } from '../model/musicSource';

export type SourceType = MusicSource;

export interface SourceInfo {
  type: SourceType;
  label: string;
}

export interface NavidromeClient {
  clientName: string;
  title: string;
  artist: string;
  songID: string;
  isPlaying: boolean;
}

export type JellyfinClient = JellyfinPlaybackClient;
export type PlexClient = PlexPlaybackClient;

export class SourcesManager {
  private activeSource: SourceType = 'spotify';

  async init(): Promise<void> {
    const storedSource = await storage.getItem('music_source');
    if (storedSource) {
      this.activeSource = storedSource as SourceType;
    }

    if (this.activeSource === 'spotify') {
      await initSpotify();
    } else if (this.activeSource === 'jellyfin') {
      await jellyfinModel.init();
    } else if (this.activeSource === 'plex') {
      await plexModel.init();
    } else if (this.activeSource === 'cider') {
      await ciderModel.init();
    } else {
      await navidromeModel.init();
    }
  }

  async setSource(source: SourceType): Promise<void> {
    await storage.setItem('music_source', source);
    this.activeSource = source;
    if (source === 'spotify') {
      await initSpotify();
    } else if (source === 'jellyfin') {
      await jellyfinModel.init();
    } else if (source === 'plex') {
      await plexModel.init();
    } else if (source === 'cider') {
      await ciderModel.init();
    } else {
      await navidromeModel.init();
    }
  }

  getActiveSourceType(): SourceType {
    return this.activeSource;
  }

  getLyricsSourceLabel(): string {
    return '';
  }

  async fetchCurrentTrack(): Promise<Song> {
    if (this.activeSource === 'spotify') {
      return await spotifyModel.fetchCurrentTrack();
    }
    if (this.activeSource === 'jellyfin') {
      return await jellyfinModel.fetchCurrentTrack();
    }
    if (this.activeSource === 'plex') {
      return await plexModel.fetchCurrentTrack();
    }
    if (this.activeSource === 'cider') {
      return await ciderModel.fetchCurrentTrack();
    }
    return await navidromeModel.fetchCurrentTrack();
  }

  async fetchNextTrack(): Promise<Song | undefined> {
    if (this.activeSource === 'spotify') {
      return await spotifyModel.fetchNextTrack();
    }
    if (this.activeSource === 'jellyfin') {
      return await jellyfinModel.fetchNextTrack();
    }
    if (this.activeSource === 'plex') {
      return await plexModel.fetchNextTrack();
    }
    if (this.activeSource === 'cider') {
      return await ciderModel.fetchNextTrack();
    }
    return await navidromeModel.fetchNextTrack();
  }

  async song_Pause(): Promise<void> {
    if (this.activeSource === 'spotify') {
      await spotifyModel.song_Pause();
    } else if (this.activeSource === 'jellyfin') {
      await jellyfinModel.song_Pause();
    } else if (this.activeSource === 'plex') {
      await plexModel.song_Pause();
    } else if (this.activeSource === 'cider') {
      await ciderModel.song_Pause();
    } else {
      await navidromeModel.song_Pause();
    }
  }

  async song_Play(): Promise<void> {
    if (this.activeSource === 'spotify') {
      await spotifyModel.song_Play();
    } else if (this.activeSource === 'jellyfin') {
      await jellyfinModel.song_Play();
    } else if (this.activeSource === 'plex') {
      await plexModel.song_Play();
    } else if (this.activeSource === 'cider') {
      await ciderModel.song_Play();
    } else {
      await navidromeModel.song_Play();
    }
  }

  async song_Back(): Promise<void> {
    if (this.activeSource === 'spotify') {
      await spotifyModel.song_Back();
    } else if (this.activeSource === 'jellyfin') {
      await jellyfinModel.song_Back();
    } else if (this.activeSource === 'plex') {
      await plexModel.song_Back();
    } else if (this.activeSource === 'cider') {
      await ciderModel.song_Back();
    } else {
      await navidromeModel.song_Back();
    }
  }

  async song_Forward(): Promise<void> {
    if (this.activeSource === 'spotify') {
      await spotifyModel.song_Forward();
    } else if (this.activeSource === 'jellyfin') {
      await jellyfinModel.song_Forward();
    } else if (this.activeSource === 'plex') {
      await plexModel.song_Forward();
    } else if (this.activeSource === 'cider') {
      await ciderModel.song_Forward();
    } else {
      await navidromeModel.song_Forward();
    }
  }

  getNavidromeClients(): NavidromeClient[] {
    if (this.activeSource === 'navidrome') {
      return navidromeModel.getPlaybackClients();
    }
    return [];
  }

  async setNavidromeClient(clientName: string): Promise<void> {
    if (this.activeSource === 'navidrome') {
      await navidromeModel.setSelectedPlaybackClient(clientName);
    }
  }

  async setSelectedNavidromeClient(clientName: string): Promise<void> {
    if (this.activeSource === 'navidrome') {
        await navidromeModel.setSelectedPlaybackClient(clientName);
    }
  }

  getJellyfinClients(): JellyfinClient[] {
    if (this.activeSource === 'jellyfin') {
      return jellyfinModel.getPlaybackClients();
    }
    return [];
  }

  async setJellyfinClient(clientId: string): Promise<void> {
    if (this.activeSource === 'jellyfin') {
      await jellyfinModel.setSelectedPlaybackClient(clientId);
    }
  }

  getPlexClients(): PlexClient[] {
    if (this.activeSource === 'plex') {
      return plexModel.getPlaybackClients();
    }
    return [];
  }

  async setPlexClient(clientId: string): Promise<void> {
    if (this.activeSource === 'plex') {
      await plexModel.setSelectedPlaybackClient(clientId);
    }
  }
}

export const sourcesManager = new SourcesManager();
