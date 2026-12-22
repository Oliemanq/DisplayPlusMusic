import Song, { song_placeholder } from './songModel';
import { downloadImageAsGrayscalePng, downloadImage } from './imageModel';
import { storage } from '../utils/storage';
import playbackOffsetModel from './playbackOffsetModel';

const AUTH_VALIDATION_TIMEOUT_MS = 10000;
const NOW_PLAYING_TIMEOUT_MS = 5000;
const CONTROL_TIMEOUT_MS = 5000;

const PLEX_PRODUCT = 'DisplayPlus Music';
const PLEX_VERSION = '4.0.2';
const PLEX_DEVICE = 'Even Hub';

function clampProgress(seconds: number, durationSeconds: number): number {
  const clamped = durationSeconds > 0 ? Math.min(seconds, durationSeconds) : seconds;
  return Math.max(0, clamped);
}

export function generatePlexClientId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `evenhub-plex-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizePlexBaseUrl(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/web(?:\/index\.html)?$/i, '')
    .replace(/\/+$/, '');
}

export function buildPlexHeaders(
  token: string,
  clientId: string,
  extraHeaders: Record<string, string> = {},
): Record<string, string> {
  return {
    Accept: 'application/json',
    'X-Plex-Token': token.trim(),
    'X-Plex-Client-Identifier': clientId.trim() || 'evenhub-plex',
    'X-Plex-Product': PLEX_PRODUCT,
    'X-Plex-Version': PLEX_VERSION,
    'X-Plex-Device': PLEX_DEVICE,
    ...extraHeaders,
  };
}

export type PlexPlayer = {
  address?: string;
  device?: string;
  machineIdentifier?: string;
  model?: string;
  platform?: string;
  product?: string;
  state?: string;
  title?: string;
  local?: boolean;
};

export type PlexSessionMetadata = {
  ratingKey?: string;
  key?: string;
  type?: string;
  title?: string;
  grandparentTitle?: string;
  originalTitle?: string;
  parentTitle?: string;
  duration?: number;
  viewOffset?: number;
  thumb?: string;
  parentThumb?: string;
  grandparentThumb?: string;
  playQueueID?: number;
  playQueueItemID?: number;
  Player?: PlexPlayer;
  User?: {
    id?: number | string;
    title?: string;
  };
};

type PlexSessionsResponse = {
  MediaContainer?: {
    size?: number;
    Metadata?: PlexSessionMetadata | PlexSessionMetadata[];
  };
};

type PlexClientEntry = {
  name?: string;
  title?: string;
  product?: string;
  machineIdentifier?: string;
  protocolCapabilities?: string | string[];
};

type PlexClientsResponse = {
  MediaContainer?: {
    Server?: PlexClientEntry | PlexClientEntry[];
  };
};

type PlexPlayQueueResponse = {
  MediaContainer?: {
    playQueueSelectedItemID?: number;
    Metadata?: PlexSessionMetadata | PlexSessionMetadata[];
  };
};

export type PlexPlaybackClient = {
  clientId: string;
  clientName: string;
  title: string;
  artist: string;
  songID: string;
  isPlaying: boolean;
  canControl: boolean;
};

export type PlexValidationResult =
  | {
      ok: true;
      normalizedBaseUrl: string;
      token: string;
      clientId: string;
    }
  | {
      ok: false;
      error: string;
      invalidField: 'url' | 'token' | 'all';
    };

class PlexAuthError extends Error {
  readonly invalidField: 'url' | 'token' | 'all';

  constructor(message: string, invalidField: 'url' | 'token' | 'all') {
    super(message);
    this.invalidField = invalidField;
  }
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);

  try {
    return await fetch(url, { ...options, signal: abort.signal });
  } finally {
    clearTimeout(timer);
  }
}

function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function getClientDisplayName(entry: PlexSessionMetadata): string {
  const product = entry.Player?.product?.trim() ?? '';
  const title = entry.Player?.title?.trim() ?? '';
  const device = entry.Player?.device?.trim() ?? '';
  const user = entry.User?.title?.trim() ?? '';

  if (product && title && product.toLowerCase() !== title.toLowerCase()) {
    return `${product} (${title})`;
  }
  return product || title || device || user || 'Unknown client';
}

function getClientKey(entry: PlexSessionMetadata): string {
  return entry.Player?.machineIdentifier?.trim() || getClientDisplayName(entry);
}

function hasPlaybackCapability(client: PlexClientEntry): boolean {
  const raw = client.protocolCapabilities;
  if (!raw) return true;
  const caps = Array.isArray(raw)
    ? raw.map(c => c.trim().toLowerCase())
    : raw.split(',').map(c => c.trim().toLowerCase());
  return caps.includes('playback');
}

export function extractPlexTrackMetadata(item: PlexSessionMetadata): {
  songID: string;
  title: string;
  artist: string;
  album: string;
  durationSeconds: number;
} {
  const artist =
    item.originalTitle?.trim()
    || item.grandparentTitle?.trim()
    || 'Unknown Artist';
  const album =
    item.parentTitle?.trim()
    || (item.type !== 'track' ? item.grandparentTitle?.trim() : '')
    || '';
  const durationSeconds =
    typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0
      ? item.duration / 1000
      : 0;

  return {
    songID: item.ratingKey?.trim() || '0',
    title: item.title?.trim() || 'Unknown Title',
    artist,
    album,
    durationSeconds,
  };
}

function songFromPlexMetadata(item: PlexSessionMetadata): Song | undefined {
  const meta = extractPlexTrackMetadata(item);
  if (meta.songID === '0' && meta.title === 'Unknown Title') {
    return undefined;
  }
  const song = new Song();
  song.addID(meta.songID);
  song.addTitle(meta.title);
  song.addArtist(meta.artist);
  song.addFeatures([]);
  song.addAlbum(meta.album);
  song.addDurationSeconds(meta.durationSeconds);
  return song;
}

function pickDefaultSession(sessions: PlexSessionMetadata[]): PlexSessionMetadata {
  return sessions.find(s => s.type === 'track') ?? sessions[0];
}

class PlexModel {
  private baseUrl = '';
  private token = '';
  private clientId = '';
  private selectedClientId = '';
  private selectedClientCanControl = false;
  private selectedMediaType: 'music' | 'video' = 'music';
  private commandCounter = 0;

  currentSong = new Song();
  private playbackClients: PlexPlaybackClient[] = [];
  private activePlayQueueId: number | undefined;
  private activePlayQueueItemId: number | undefined;
  private nextTrackCache = new Map<string, Song | null>();

  private lastSnapshotAt = 0;
  private lastSnapshotSongID = '0';
  private lastSnapshotProgressSeconds = 0;
  private lastSnapshotIsPlaying = false;
  private lastServerProgress = 0;
  private lastServerProgressAdvancedAt = 0;
  private persistentBackwardDriftCount = 0;
  private lastWrittenDisplayProgress = 0;
  private lastAppliedOffsetSeconds = 0;

  // Plex clients typically report viewOffset every ~10 seconds rather than continuously.
  private readonly FORWARD_DRIFT_THRESHOLD = 0.5;
  private readonly BACKWARD_JUMP_THRESHOLD = 2.0;
  private readonly PERSISTENT_BACKWARD_DRIFT_THRESHOLD = 0.75;
  private readonly PERSISTENT_BACKWARD_POLLS = 3;
  private readonly SERVER_SEEK_BACK_THRESHOLD = 0.5;
  private readonly SERVER_STALL_TIMEOUT_SECONDS = 15.0;

  async init(): Promise<boolean> {
    this.baseUrl = normalizePlexBaseUrl((await storage.getItem('plex_base_url')) ?? '');
    this.token = (await storage.getItem('plex_token')) ?? '';
    this.clientId = (await storage.getItem('plex_client_identifier')) ?? '';
    this.selectedClientId = (await storage.getItem('plex_selected_client')) ?? '';

    if (!this.clientId) {
      this.clientId = generatePlexClientId();
      await storage.setItem('plex_client_identifier', this.clientId).catch(() => {});
    }

    this.lastSnapshotAt = 0;
    this.lastSnapshotSongID = '0';
    this.lastSnapshotProgressSeconds = 0;
    this.lastSnapshotIsPlaying = false;
    this.lastServerProgress = 0;
    this.lastServerProgressAdvancedAt = 0;
    this.persistentBackwardDriftCount = 0;
    this.lastWrittenDisplayProgress = 0;
    this.lastAppliedOffsetSeconds = 0;
    this.activePlayQueueId = undefined;
    this.activePlayQueueItemId = undefined;
    this.nextTrackCache.clear();

    const isConfigured = Boolean(this.baseUrl && this.token);
    const popup = document.getElementById('spotify-auth-popup');
    if (popup) {
      popup.style.display = isConfigured ? 'none' : 'flex';
    }

    return isConfigured;
  }

  /**
   * Verifies server reachability and X-Plex-Token session permissions before persisting.
   */
  async validateCredentials(baseUrl: string, token: string): Promise<PlexValidationResult> {
    const normalizedBaseUrl = normalizePlexBaseUrl(baseUrl);
    const trimmedToken = token.trim();

    if (!normalizedBaseUrl && !trimmedToken) {
      return {
        ok: false,
        error: 'Please provide your Plex server URL and X-Plex-Token.',
        invalidField: 'all',
      };
    }

    if (!normalizedBaseUrl) {
      return {
        ok: false,
        error: 'Please provide your Plex server URL.',
        invalidField: 'url',
      };
    }

    if (!trimmedToken) {
      return {
        ok: false,
        error: 'Please provide your X-Plex-Token.',
        invalidField: 'token',
      };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(normalizedBaseUrl);
    } catch {
      return {
        ok: false,
        error: 'Invalid Plex server URL. Include http:// or https://.',
        invalidField: 'url',
      };
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return {
        ok: false,
        error: 'Plex server URL must start with http:// or https://.',
        invalidField: 'url',
      };
    }

    const existingClientId = ((await storage.getItem('plex_client_identifier')) ?? '').trim();
    const clientId = existingClientId || this.clientId || generatePlexClientId();

    try {
      const response = await fetchWithTimeout(
        `${normalizedBaseUrl}/status/sessions`,
        {
          method: 'GET',
          headers: buildPlexHeaders(trimmedToken, clientId),
        },
        AUTH_VALIDATION_TIMEOUT_MS,
      );

      const data = (await response.json().catch(() => null)) as PlexSessionsResponse | null;

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new PlexAuthError(
            'Invalid X-Plex-Token, or this token is not from the server owner/admin account.',
            'token',
          );
        }
        if (response.status === 404) {
          throw new PlexAuthError('Plex Media Server API not found at this URL (404).', 'url');
        }
        throw new PlexAuthError(`Plex server returned HTTP ${response.status}.`, 'url');
      }

      if (!data?.MediaContainer) {
        throw new PlexAuthError('Server did not return a valid Plex Media Server response.', 'url');
      }

      return {
        ok: true,
        normalizedBaseUrl,
        token: trimmedToken,
        clientId,
      };
    } catch (error) {
      if (error instanceof PlexAuthError) {
        return {
          ok: false,
          error: error.message,
          invalidField: error.invalidField,
        };
      }
      if (error instanceof Error && error.name === 'AbortError') {
        return {
          ok: false,
          error: 'Connection timed out. Check the Plex server URL and network.',
          invalidField: 'url',
        };
      }
      return {
        ok: false,
        error: 'Could not reach the Plex server. Check the URL, CORS/HTTPS settings, and network connection.',
        invalidField: 'url',
      };
    }
  }

  private async getSessions(): Promise<PlexSessionMetadata[]> {
    if (!this.baseUrl || !this.token) {
      return [];
    }

    const response = await fetchWithTimeout(
      `${this.baseUrl}/status/sessions`,
      {
        method: 'GET',
        headers: buildPlexHeaders(this.token, this.clientId),
      },
      NOW_PLAYING_TIMEOUT_MS,
    );

    if (!response.ok) {
      throw new Error(`Plex sessions request failed: ${response.status}`);
    }

    const data = (await response.json().catch(() => null)) as PlexSessionsResponse | null;
    return toArray(data?.MediaContainer?.Metadata);
  }

  /**
   * Queries /clients to detect which active players are registered as controllable
   * Plex Companion targets on the server's local network.
   */
  private async getControllableClientIds(): Promise<Set<string>> {
    const controllable = new Set<string>();
    if (!this.baseUrl || !this.token) {
      return controllable;
    }

    try {
      const response = await fetchWithTimeout(
        `${this.baseUrl}/clients`,
        {
          method: 'GET',
          headers: buildPlexHeaders(this.token, this.clientId),
        },
        NOW_PLAYING_TIMEOUT_MS,
      );

      if (!response.ok) {
        return controllable;
      }

      const data = (await response.json().catch(() => null)) as PlexClientsResponse | null;
      const clients = toArray(data?.MediaContainer?.Server);
      for (const client of clients) {
        const id = client.machineIdentifier?.trim();
        if (id && hasPlaybackCapability(client)) {
          controllable.add(id);
        }
      }
    } catch {
      // Non-fatal: clients simply remain read-only when /clients is unreachable
    }

    return controllable;
  }

  getPlaybackClients(): PlexPlaybackClient[] {
    return this.playbackClients;
  }

  getSelectedPlaybackClient(): string {
    return this.selectedClientId;
  }

  async setSelectedPlaybackClient(clientId: string): Promise<void> {
    this.selectedClientId = clientId;
    await storage.setItem('plex_selected_client', clientId);
  }

  async fetchCurrentTrack(): Promise<Song> {
    try {
      const [sessions, controllableIds] = await Promise.all([
        this.getSessions(),
        this.getControllableClientIds(),
      ]);

      const isControllableSession = (session: PlexSessionMetadata): boolean => {
        const machineId = session.Player?.machineIdentifier?.trim();
        return Boolean(machineId && controllableIds.has(machineId));
      };

      this.playbackClients = sessions.map(session => {
        const meta = extractPlexTrackMetadata(session);
        return {
          clientId: getClientKey(session),
          clientName: getClientDisplayName(session),
          title: meta.title,
          artist: meta.artist,
          songID: meta.songID,
          isPlaying: session.Player?.state === 'playing',
          canControl: isControllableSession(session),
        };
      });

      if (sessions.length === 0) {
        this.activePlayQueueId = undefined;
        this.activePlayQueueItemId = undefined;
        if (this.currentSong.songID === '0') {
          this.selectedClientCanControl = false;
        } else {
          // If the previously selected client disappeared from /status/sessions, re-check /clients
          // so we don't advertise dead controls when no Companion target exists.
          if (this.selectedClientId && !controllableIds.has(this.selectedClientId)) {
            this.selectedClientCanControl = false;
          }
          this.currentSong.addisPlaying(false);
          this.lastSnapshotIsPlaying = false;
          return this.currentSong;
        }
        return song_placeholder;
      }

      const selectedSession =
        sessions.find(s => getClientKey(s) === this.selectedClientId)
        ?? sessions.find(s => getClientDisplayName(s) === this.selectedClientId)
        ?? pickDefaultSession(sessions);

      const selectedClientId = getClientKey(selectedSession);
      if (selectedClientId !== this.selectedClientId) {
        this.selectedClientId = selectedClientId;
        await storage.setItem('plex_selected_client', selectedClientId);
      }

      this.selectedClientCanControl = isControllableSession(selectedSession);
      this.selectedMediaType = selectedSession.type === 'track' ? 'music' : 'video';
      this.activePlayQueueId = typeof selectedSession.playQueueID === 'number'
        ? selectedSession.playQueueID
        : undefined;
      this.activePlayQueueItemId = typeof selectedSession.playQueueItemID === 'number'
        ? selectedSession.playQueueItemID
        : undefined;

      const meta = extractPlexTrackMetadata(selectedSession);
      const song = new Song();
      song.addID(meta.songID);
      song.addTitle(meta.title);
      song.addArtist(meta.artist);
      song.addFeatures([]);
      song.addAlbum(meta.album);
      song.addDurationSeconds(meta.durationSeconds);

      const now = performance.now();
      const sameTrack = song.songID === this.lastSnapshotSongID && this.lastSnapshotSongID !== '0';
      const isPlaying = selectedSession.Player?.state === 'playing';
      const playbackStateChanged = isPlaying !== this.lastSnapshotIsPlaying;
      const serverProgress =
        typeof selectedSession.viewOffset === 'number' && Number.isFinite(selectedSession.viewOffset)
          ? Math.max(0, selectedSession.viewOffset / 1000)
          : 0;

      let progressSeconds = serverProgress;
      let correctedFromServer = false;

      if (sameTrack && this.lastSnapshotAt > 0 && !playbackStateChanged && isPlaying) {
        const elapsedSeconds = Math.max(0, (now - this.lastSnapshotAt) / 1000);
        const localProgress = this.lastSnapshotProgressSeconds + elapsedSeconds;
        const serverDeltaFromLast = serverProgress - this.lastServerProgress;

        if (serverDeltaFromLast < -this.SERVER_SEEK_BACK_THRESHOLD) {
          console.log(`[Plex] Backward seek detected. Syncing (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
          progressSeconds = serverProgress;
          correctedFromServer = true;
          this.lastServerProgress = serverProgress;
          this.lastServerProgressAdvancedAt = now;
          this.persistentBackwardDriftCount = 0;
        } else if (serverDeltaFromLast <= 0.01) {
          const staleSeconds = (now - this.lastServerProgressAdvancedAt) / 1000;
          if (staleSeconds >= this.SERVER_STALL_TIMEOUT_SECONDS) {
            console.log(`[Plex] Playback stalled at ${serverProgress.toFixed(2)}s. Re-syncing.`);
            progressSeconds = serverProgress;
            correctedFromServer = true;
            this.persistentBackwardDriftCount = 0;
          } else {
            progressSeconds = localProgress;
          }
        } else {
          this.lastServerProgress = serverProgress;
          this.lastServerProgressAdvancedAt = now;

          const forwardDrift = serverProgress - localProgress;
          const backwardDrift = localProgress - serverProgress;

          if (forwardDrift > this.FORWARD_DRIFT_THRESHOLD) {
            console.log(`[Plex] Forward drift detected. Correcting (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
            progressSeconds = serverProgress;
            correctedFromServer = true;
            this.persistentBackwardDriftCount = 0;
          } else if (backwardDrift > this.BACKWARD_JUMP_THRESHOLD) {
            console.log(`[Plex] Large backward drift detected. Correcting (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
            progressSeconds = serverProgress;
            correctedFromServer = true;
            this.persistentBackwardDriftCount = 0;
          } else if (backwardDrift > this.PERSISTENT_BACKWARD_DRIFT_THRESHOLD) {
            this.persistentBackwardDriftCount += 1;
            if (this.persistentBackwardDriftCount >= this.PERSISTENT_BACKWARD_POLLS) {
              console.log(`[Plex] Persistent backward drift detected. Correcting (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
              progressSeconds = serverProgress;
              correctedFromServer = true;
              this.persistentBackwardDriftCount = 0;
            } else {
              progressSeconds = localProgress;
            }
          } else {
            this.persistentBackwardDriftCount = 0;
            progressSeconds = localProgress;
          }
        }
      } else {
        this.lastServerProgress = serverProgress;
        this.lastServerProgressAdvancedAt = now;
        this.persistentBackwardDriftCount = 0;
      }

      if (song.durationSeconds > 0) {
        progressSeconds = Math.min(progressSeconds, song.durationSeconds);
      }

      const offsetSeconds = playbackOffsetModel.getOffsetSeconds();
      const displayProgressSeconds = clampProgress(progressSeconds + offsetSeconds, song.durationSeconds);

      song.addProgressSeconds(displayProgressSeconds);
      song.addisPlaying(isPlaying);
      song.addChangedState(song.songID !== this.currentSong.songID);

      if (!sameTrack) {
        this.currentSong = song;
        this.lastWrittenDisplayProgress = displayProgressSeconds;
        this.fetchArtAsync(selectedSession, this.currentSong).catch(console.error);
      } else {
        this.currentSong.addTitle(song.title);
        this.currentSong.addArtist(song.artist);
        this.currentSong.addFeatures(song.features);
        this.currentSong.addAlbum(song.album);
        this.currentSong.addDurationSeconds(song.durationSeconds);

        const pollQuickActive = this.currentSong.progressSeconds !== this.lastWrittenDisplayProgress;
        const offsetChanged = offsetSeconds !== this.lastAppliedOffsetSeconds;
        if (
          correctedFromServer ||
          !isPlaying ||
          playbackStateChanged ||
          offsetChanged ||
          !pollQuickActive ||
          Math.abs(displayProgressSeconds - this.currentSong.progressSeconds) >= 0.25
        ) {
          this.currentSong.addProgressSeconds(displayProgressSeconds);
          this.lastWrittenDisplayProgress = displayProgressSeconds;
        }
        this.currentSong.addisPlaying(isPlaying);
        this.currentSong.addChangedState(false);
      }

      this.lastAppliedOffsetSeconds = offsetSeconds;
      this.lastSnapshotAt = now;
      this.lastSnapshotSongID = song.songID;
      this.lastSnapshotProgressSeconds = progressSeconds;
      this.lastSnapshotIsPlaying = isPlaying;

      return this.currentSong;
    } catch (error) {
      console.error('[Plex] fetchCurrentTrack failed:', error);
      return this.currentSong.songID === '0' ? song_placeholder : this.currentSong;
    }
  }

  async fetchNextTrack(): Promise<Song | undefined> {
    if (!this.baseUrl || !this.token || this.activePlayQueueId === undefined) {
      return undefined;
    }

    const cacheKey = `${this.activePlayQueueId}:${this.activePlayQueueItemId ?? this.currentSong.songID}`;
    if (this.nextTrackCache.has(cacheKey)) {
      return this.nextTrackCache.get(cacheKey) ?? undefined;
    }

    try {
      const response = await fetchWithTimeout(
        `${this.baseUrl}/playQueues/${encodeURIComponent(String(this.activePlayQueueId))}`,
        {
          method: 'GET',
          headers: buildPlexHeaders(this.token, this.clientId),
        },
        NOW_PLAYING_TIMEOUT_MS,
      );

      if (!response.ok) {
        this.nextTrackCache.set(cacheKey, null);
        return undefined;
      }

      const data = (await response.json().catch(() => null)) as PlexPlayQueueResponse | null;
      const items = toArray(data?.MediaContainer?.Metadata);
      if (items.length === 0) {
        this.nextTrackCache.set(cacheKey, null);
        return undefined;
      }

      const targetItemId = this.activePlayQueueItemId ?? data?.MediaContainer?.playQueueSelectedItemID;
      let currentIndex = targetItemId !== undefined
        ? items.findIndex(item => item.playQueueItemID === targetItemId)
        : -1;
      if (currentIndex === -1 && this.currentSong.songID !== '0') {
        currentIndex = items.findIndex(item => item.ratingKey === this.currentSong.songID);
      }

      const nextItem = currentIndex >= 0 ? items[currentIndex + 1] : undefined;
      const nextSong = nextItem && nextItem.ratingKey !== this.currentSong.songID
        ? songFromPlexMetadata(nextItem)
        : undefined;
      this.nextTrackCache.set(cacheKey, nextSong ?? null);
      return nextSong;
    } catch {
      return undefined;
    }
  }

  supportsControl(): boolean {
    return this.selectedClientCanControl;
  }

  private async sendControl(
    command: 'pause' | 'play' | 'skipPrevious' | 'skipNext',
  ): Promise<void> {
    if (!this.selectedClientCanControl || !this.selectedClientId || !this.baseUrl || !this.token) {
      console.log(`[Plex] ${command} ignored — the selected player is not remote-controllable.`);
      return;
    }

    try {
      this.commandCounter += 1;
      const params = new URLSearchParams({
        type: this.selectedMediaType,
        commandID: String(this.commandCounter),
      });
      const response = await fetchWithTimeout(
        `${this.baseUrl}/player/playback/${command}?${params.toString()}`,
        {
          method: 'GET',
          headers: buildPlexHeaders(this.token, this.clientId, {
            'X-Plex-Target-Client-Identifier': this.selectedClientId,
          }),
        },
        CONTROL_TIMEOUT_MS,
      );

      if (!response.ok) {
        console.error(`[Plex] ${command} failed: HTTP ${response.status}`);
        return;
      }

      if (command === 'pause') this.currentSong.addisPlaying(false);
      if (command === 'play') this.currentSong.addisPlaying(true);
    } catch (error) {
      console.error(`[Plex] ${command} failed:`, error);
    }
  }

  async song_Pause() {
    await this.sendControl('pause');
  }

  async song_Play() {
    await this.sendControl('play');
  }

  async song_Back() {
    await this.sendControl('skipPrevious');
  }

  async song_Forward() {
    await this.sendControl('skipNext');
  }

  private async fetchArtAsync(item: PlexSessionMetadata, song: Song): Promise<void> {
    try {
      if (!this.baseUrl || !this.token) return;

      const thumbPaths = [item.thumb, item.parentThumb, item.grandparentThumb]
        .map(path => path?.trim() ?? '')
        .filter(Boolean);

      let imageBlob: Blob | null = null;
      for (const path of thumbPaths) {
        const url = path.startsWith('http://') || path.startsWith('https://')
          ? path
          : `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
        const response = await fetchWithTimeout(
          url,
          {
            method: 'GET',
            headers: buildPlexHeaders(this.token, this.clientId),
          },
          NOW_PLAYING_TIMEOUT_MS,
        );
        if (response.ok) {
          imageBlob = await response.blob();
          break;
        }
      }

      if (!imageBlob) return;

      const [raw, color] = await Promise.all([
        downloadImageAsGrayscalePng(imageBlob, 144, 144),
        downloadImage(imageBlob, 120, 120),
      ]);

      if (this.currentSong === song) {
        song.addArtRaw(raw);
        song.addArtColor(color);
        console.log(`[Plex] Art ready for: ${song.title}`);
      }
    } catch (error) {
      console.error('[Plex] Art fetch failed:', error);
    }
  }
}

const plexModel = new PlexModel();
export default plexModel;
