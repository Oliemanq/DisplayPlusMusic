import Song, { song_placeholder } from './songModel';
import { downloadImageAsGrayscalePng, downloadImage } from './imageModel';
import { storage } from '../utils/storage';
import playbackOffsetModel from './playbackOffsetModel';

const TICKS_PER_SECOND = 10_000_000;
const AUTH_VALIDATION_TIMEOUT_MS = 10000;
const NOW_PLAYING_TIMEOUT_MS = 5000;
const CONTROL_TIMEOUT_MS = 5000;

const JELLYFIN_CLIENT_NAME = 'DisplayPlus Music';
const JELLYFIN_DEVICE_NAME = 'Even Hub';
const JELLYFIN_CLIENT_VERSION = '4.0.2';

function clampProgress(seconds: number, durationSeconds: number): number {
  const clamped = durationSeconds > 0 ? Math.min(seconds, durationSeconds) : seconds;
  return Math.max(0, clamped);
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/["\r\n]/g, '').trim();
}

export function generateJellyfinDeviceId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `evenhub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeJellyfinBaseUrl(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/web(?:\/index\.html)?$/i, '')
    .replace(/\/+$/, '');
}

export function buildJellyfinAuthHeader(deviceId: string, accessToken?: string): string {
  const safeDeviceId = sanitizeHeaderValue(deviceId || 'evenhub');
  const parts = [
    `Client="${JELLYFIN_CLIENT_NAME}"`,
    `Device="${JELLYFIN_DEVICE_NAME}"`,
    `DeviceId="${safeDeviceId}"`,
    `Version="${JELLYFIN_CLIENT_VERSION}"`,
  ];
  const trimmedToken = accessToken ? sanitizeHeaderValue(accessToken) : '';
  if (trimmedToken) {
    parts.push(`Token="${trimmedToken}"`);
  }
  return `MediaBrowser ${parts.join(', ')}`;
}

export type JellyfinPlayState = {
  PositionTicks?: number | null;
  CanSeek?: boolean;
  IsPaused?: boolean;
  IsMuted?: boolean;
  VolumeLevel?: number | null;
  RepeatMode?: string;
};

export type JellyfinNowPlayingItem = {
  Id?: string;
  Name?: string;
  Type?: string;
  MediaType?: string;
  Artists?: string[];
  ArtistItems?: Array<{ Name?: string; Id?: string }>;
  AlbumArtist?: string;
  Album?: string;
  AlbumId?: string;
  AlbumPrimaryImageTag?: string;
  ImageTags?: { Primary?: string; [key: string]: string | undefined };
  RunTimeTicks?: number | null;
  SeriesName?: string;
  SeasonName?: string;
};

export type JellyfinQueueItem = {
  Id?: string;
  PlaylistItemId?: string;
};

export type JellyfinSession = {
  Id?: string;
  UserId?: string;
  UserName?: string;
  Client?: string;
  DeviceName?: string;
  DeviceId?: string;
  IsActive?: boolean;
  SupportsMediaControl?: boolean;
  SupportsRemoteControl?: boolean;
  Capabilities?: {
    SupportsMediaControl?: boolean;
    SupportedCommands?: string[];
    PlayableMediaTypes?: string[];
  };
  NowPlayingItem?: JellyfinNowPlayingItem | null;
  PlayState?: JellyfinPlayState | null;
  PlaylistItemId?: string | null;
  NowPlayingQueue?: JellyfinQueueItem[] | null;
  NowPlayingQueueFullItems?: JellyfinNowPlayingItem[] | null;
};

type JellyfinAuthResponse = {
  User?: {
    Id?: string;
    Name?: string;
  };
  AccessToken?: string;
};

export type JellyfinPlaybackClient = {
  clientId: string;
  sessionId: string;
  clientName: string;
  title: string;
  artist: string;
  songID: string;
  isPlaying: boolean;
  canControl: boolean;
};

export type JellyfinValidationResult =
  | {
      ok: true;
      normalizedBaseUrl: string;
      accessToken: string;
      userId: string;
      deviceId: string;
    }
  | {
      ok: false;
      error: string;
      invalidField: 'url' | 'credentials' | 'all';
    };

class JellyfinAuthError extends Error {
  readonly invalidField: 'url' | 'credentials' | 'all';

  constructor(message: string, invalidField: 'url' | 'credentials' | 'all') {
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

function getClientDisplayName(session: JellyfinSession): string {
  const client = session.Client?.trim() ?? '';
  const device = session.DeviceName?.trim() ?? '';
  const user = session.UserName?.trim() ?? '';

  if (client && device && client.toLowerCase() !== device.toLowerCase()) {
    return `${client} (${device})`;
  }
  return client || device || user || 'Unknown client';
}

function getClientKey(session: JellyfinSession): string {
  return session.DeviceId?.trim() || getClientDisplayName(session);
}

function isSessionControllable(session: JellyfinSession): boolean {
  const mediaControl = session.SupportsMediaControl ?? session.Capabilities?.SupportsMediaControl;
  return (mediaControl ?? session.SupportsRemoteControl) === true;
}

export function extractJellyfinTrackMetadata(item: JellyfinNowPlayingItem): {
  songID: string;
  title: string;
  artist: string;
  features: string[];
  album: string;
  durationSeconds: number;
} {
  let artists = (item.Artists ?? []).map(a => a.trim()).filter(Boolean);
  if (artists.length === 0 && item.ArtistItems) {
    artists = item.ArtistItems.map(a => a.Name?.trim() ?? '').filter(Boolean);
  }
  if (artists.length === 0 && item.AlbumArtist?.trim()) {
    artists = [item.AlbumArtist.trim()];
  }
  if (artists.length === 0 && item.SeriesName?.trim()) {
    artists = [item.SeriesName.trim()];
  }

  const durationSeconds =
    typeof item.RunTimeTicks === 'number' && Number.isFinite(item.RunTimeTicks) && item.RunTimeTicks > 0
      ? item.RunTimeTicks / TICKS_PER_SECOND
      : 0;

  return {
    songID: item.Id?.trim() || '0',
    title: item.Name?.trim() || 'Unknown Title',
    artist: artists.length > 0 ? artists.join(', ') : 'Unknown Artist',
    features: artists.slice(1),
    album: item.Album?.trim() || item.SeriesName?.trim() || '',
    durationSeconds,
  };
}

function toClientSummary(session: JellyfinSession): JellyfinPlaybackClient {
  const item = session.NowPlayingItem!;
  const meta = extractJellyfinTrackMetadata(item);
  const isPlaying = session.PlayState ? session.PlayState.IsPaused !== true : false;
  return {
    clientId: getClientKey(session),
    sessionId: session.Id ?? '',
    clientName: getClientDisplayName(session),
    title: meta.title,
    artist: meta.artist,
    songID: meta.songID,
    isPlaying,
    canControl: isSessionControllable(session) && Boolean(session.Id),
  };
}

function isAudioItem(item: JellyfinNowPlayingItem | null | undefined): boolean {
  return item?.MediaType === 'Audio' || item?.Type === 'Audio' || item?.Type === 'AudioBook';
}

function pickDefaultSession(sessions: JellyfinSession[], userId: string): JellyfinSession {
  return (
    sessions.find(s => (!userId || s.UserId === userId) && isAudioItem(s.NowPlayingItem))
    ?? sessions.find(s => !userId || s.UserId === userId)
    ?? sessions.find(s => isAudioItem(s.NowPlayingItem))
    ?? sessions[0]
  );
}

function songFromJellyfinItem(item: JellyfinNowPlayingItem): Song | undefined {
  const meta = extractJellyfinTrackMetadata(item);
  if (meta.songID === '0' && meta.title === 'Unknown Title') {
    return undefined;
  }
  const song = new Song();
  song.addID(meta.songID);
  song.addTitle(meta.title);
  song.addArtist(meta.artist);
  song.addFeatures(meta.features);
  song.addAlbum(meta.album);
  song.addDurationSeconds(meta.durationSeconds);
  return song;
}

class JellyfinModel {
  private baseUrl = '';
  private accessToken = '';
  private userId = '';
  private deviceId = '';
  private selectedClientId = '';
  private selectedSessionId = '';
  private selectedCanControl = false;

  currentSong = new Song();
  private playbackClients: JellyfinPlaybackClient[] = [];
  private nextQueueItemId = '';
  private nextQueueFullSong?: Song;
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

  // Jellyfin clients typically report PositionTicks every 5-10 seconds rather than
  // continuously. Avoid snapping backwards between reports while still responding to seeks/stalls.
  private readonly FORWARD_DRIFT_THRESHOLD = 0.5;
  private readonly BACKWARD_JUMP_THRESHOLD = 2.0;
  private readonly PERSISTENT_BACKWARD_DRIFT_THRESHOLD = 0.75;
  private readonly PERSISTENT_BACKWARD_POLLS = 3;
  private readonly SERVER_SEEK_BACK_THRESHOLD = 0.5;
  private readonly SERVER_STALL_TIMEOUT_SECONDS = 15.0;

  async init(): Promise<boolean> {
    this.baseUrl = normalizeJellyfinBaseUrl((await storage.getItem('jellyfin_base_url')) ?? '');
    this.accessToken = (await storage.getItem('jellyfin_access_token')) ?? '';
    this.userId = (await storage.getItem('jellyfin_user_id')) ?? '';
    this.deviceId = (await storage.getItem('jellyfin_device_id')) ?? '';
    this.selectedClientId = (await storage.getItem('jellyfin_selected_client')) ?? '';

    if (!this.deviceId) {
      this.deviceId = generateJellyfinDeviceId();
      await storage.setItem('jellyfin_device_id', this.deviceId).catch(() => {});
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
    this.nextQueueItemId = '';
    this.nextQueueFullSong = undefined;
    this.nextTrackCache.clear();

    const isConfigured = Boolean(this.baseUrl && this.accessToken);
    const popup = document.getElementById('spotify-auth-popup');
    if (popup) {
      popup.style.display = isConfigured ? 'none' : 'flex';
    }

    return isConfigured;
  }

  private buildHeaders(extraHeaders: Record<string, string> = {}): Record<string, string> {
    return {
      Accept: 'application/json',
      Authorization: buildJellyfinAuthHeader(this.deviceId || 'evenhub', this.accessToken),
      ...extraHeaders,
    };
  }

  /**
   * Authenticates against Jellyfin /Users/AuthenticateByName before persisting credentials.
   */
  async validateCredentials(
    baseUrl: string,
    username: string,
    password: string,
  ): Promise<JellyfinValidationResult> {
    const normalizedBaseUrl = normalizeJellyfinBaseUrl(baseUrl);
    const trimmedUsername = username.trim();

    if (!normalizedBaseUrl && !trimmedUsername && !password) {
      return {
        ok: false,
        error: 'Please provide Jellyfin server URL and username.',
        invalidField: 'all',
      };
    }

    if (!normalizedBaseUrl) {
      return {
        ok: false,
        error: 'Please provide your Jellyfin server URL.',
        invalidField: 'url',
      };
    }

    if (!trimmedUsername) {
      return {
        ok: false,
        error: 'Please provide your Jellyfin username.',
        invalidField: 'credentials',
      };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(normalizedBaseUrl);
    } catch {
      return {
        ok: false,
        error: 'Invalid Jellyfin server URL. Include http:// or https://.',
        invalidField: 'url',
      };
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return {
        ok: false,
        error: 'Jellyfin server URL must start with http:// or https://.',
        invalidField: 'url',
      };
    }

    const existingDeviceId = ((await storage.getItem('jellyfin_device_id')) ?? '').trim();
    const deviceId = existingDeviceId || this.deviceId || generateJellyfinDeviceId();

    try {
      const response = await fetchWithTimeout(
        `${normalizedBaseUrl}/Users/AuthenticateByName`,
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: buildJellyfinAuthHeader(deviceId),
          },
          body: JSON.stringify({
            Username: trimmedUsername,
            Pw: password,
          }),
        },
        AUTH_VALIDATION_TIMEOUT_MS,
      );

      const data = (await response.json().catch(() => null)) as JellyfinAuthResponse | null;

      if (!response.ok) {
        if (response.status === 401 || response.status === 403 || response.status === 400) {
          throw new JellyfinAuthError('Invalid Jellyfin username or password.', 'credentials');
        }
        if (response.status === 404) {
          throw new JellyfinAuthError('Jellyfin API not found at this URL (404).', 'url');
        }
        throw new JellyfinAuthError(`Jellyfin server returned HTTP ${response.status}.`, 'url');
      }

      if (!data?.AccessToken || !data?.User?.Id) {
        throw new JellyfinAuthError(
          'Server did not return a valid Jellyfin authentication response.',
          'url',
        );
      }

      return {
        ok: true,
        normalizedBaseUrl,
        accessToken: data.AccessToken,
        userId: data.User.Id,
        deviceId,
      };
    } catch (error) {
      if (error instanceof JellyfinAuthError) {
        return {
          ok: false,
          error: error.message,
          invalidField: error.invalidField,
        };
      }
      if (error instanceof Error && error.name === 'AbortError') {
        return {
          ok: false,
          error: 'Connection timed out. Check the Jellyfin server URL and network.',
          invalidField: 'url',
        };
      }
      return {
        ok: false,
        error: 'Could not reach the Jellyfin server. Check the URL and network connection.',
        invalidField: 'url',
      };
    }
  }

  private async getSessions(): Promise<JellyfinSession[]> {
    if (!this.baseUrl || !this.accessToken) {
      return [];
    }

    const response = await fetchWithTimeout(
      `${this.baseUrl}/Sessions`,
      { method: 'GET', headers: this.buildHeaders() },
      NOW_PLAYING_TIMEOUT_MS,
    );

    if (!response.ok) {
      throw new Error(`Jellyfin sessions request failed: ${response.status}`);
    }

    const data = (await response.json().catch(() => null)) as JellyfinSession[] | null;
    return Array.isArray(data) ? data : [];
  }

  getPlaybackClients(): JellyfinPlaybackClient[] {
    return this.playbackClients;
  }

  getSelectedPlaybackClient(): string {
    return this.selectedClientId;
  }

  async setSelectedPlaybackClient(clientId: string): Promise<void> {
    this.selectedClientId = clientId;
    await storage.setItem('jellyfin_selected_client', clientId);
  }

  private updateNextQueueFromSession(session: JellyfinSession, currentItemId: string): void {
    this.nextQueueItemId = '';
    this.nextQueueFullSong = undefined;

    const fullItems = session.NowPlayingQueueFullItems;
    if (Array.isArray(fullItems) && fullItems.length > 0) {
      const queue = session.NowPlayingQueue;
      let currentIndex = -1;
      if (Array.isArray(queue) && session.PlaylistItemId) {
        currentIndex = queue.findIndex(q => q.PlaylistItemId === session.PlaylistItemId);
      }
      if (currentIndex === -1) {
        currentIndex = fullItems.findIndex(item => item.Id === currentItemId);
      }
      const nextFull = currentIndex >= 0 ? fullItems[currentIndex + 1] : undefined;
      if (nextFull && nextFull.Id && nextFull.Id !== currentItemId) {
        this.nextQueueFullSong = songFromJellyfinItem(nextFull);
        this.nextQueueItemId = nextFull.Id;
        return;
      }
    }

    const queue = session.NowPlayingQueue;
    if (!Array.isArray(queue) || queue.length === 0) {
      return;
    }

    let currentIndex = session.PlaylistItemId
      ? queue.findIndex(q => q.PlaylistItemId === session.PlaylistItemId)
      : -1;
    if (currentIndex === -1) {
      currentIndex = queue.findIndex(q => q.Id === currentItemId);
    }

    const nextQueueItem = currentIndex >= 0 ? queue[currentIndex + 1] : undefined;
    if (nextQueueItem?.Id && nextQueueItem.Id !== currentItemId) {
      this.nextQueueItemId = nextQueueItem.Id;
    }
  }

  async fetchCurrentTrack(): Promise<Song> {
    try {
      const allSessions = await this.getSessions();
      const activeSessions = allSessions.filter(
        session => Boolean(session.NowPlayingItem?.Id || session.NowPlayingItem?.Name),
      );

      this.playbackClients = activeSessions.map(toClientSummary);

      if (activeSessions.length === 0) {
        this.nextQueueItemId = '';
        this.nextQueueFullSong = undefined;

        const matchingIdle = this.selectedClientId
          ? allSessions.find(
              s => getClientKey(s) === this.selectedClientId || getClientDisplayName(s) === this.selectedClientId,
            )
          : undefined;
        if (matchingIdle) {
          this.selectedSessionId = matchingIdle.Id ?? this.selectedSessionId;
          this.selectedCanControl = isSessionControllable(matchingIdle) && this.selectedSessionId !== '';
        } else if (this.currentSong.songID === '0') {
          this.selectedCanControl = false;
          this.selectedSessionId = '';
        }

        if (this.currentSong.songID !== '0') {
          this.currentSong.addisPlaying(false);
          this.lastSnapshotIsPlaying = false;
          return this.currentSong;
        }
        return song_placeholder;
      }

      const selectedSession =
        activeSessions.find(s => getClientKey(s) === this.selectedClientId)
        ?? activeSessions.find(s => getClientDisplayName(s) === this.selectedClientId)
        ?? pickDefaultSession(activeSessions, this.userId);

      this.selectedSessionId = selectedSession.Id ?? '';
      this.selectedCanControl = isSessionControllable(selectedSession) && this.selectedSessionId !== '';

      const selectedClientId = getClientKey(selectedSession);
      if (selectedClientId !== this.selectedClientId) {
        this.selectedClientId = selectedClientId;
        await storage.setItem('jellyfin_selected_client', selectedClientId);
      }

      const item = selectedSession.NowPlayingItem!;
      const meta = extractJellyfinTrackMetadata(item);

      this.updateNextQueueFromSession(selectedSession, meta.songID);

      const song = new Song();
      song.addID(meta.songID);
      song.addTitle(meta.title);
      song.addArtist(meta.artist);
      song.addFeatures(meta.features);
      song.addAlbum(meta.album);
      song.addDurationSeconds(meta.durationSeconds);

      const now = performance.now();
      const sameTrack = song.songID === this.lastSnapshotSongID && this.lastSnapshotSongID !== '0';
      const isPlaying = selectedSession.PlayState ? selectedSession.PlayState.IsPaused !== true : false;
      const playbackStateChanged = isPlaying !== this.lastSnapshotIsPlaying;

      const rawTicks = selectedSession.PlayState?.PositionTicks;
      const serverProgress =
        typeof rawTicks === 'number' && Number.isFinite(rawTicks)
          ? Math.max(0, rawTicks / TICKS_PER_SECOND)
          : 0;

      let progressSeconds = serverProgress;
      let correctedFromServer = false;

      if (sameTrack && this.lastSnapshotAt > 0 && !playbackStateChanged && isPlaying) {
        const elapsedSeconds = Math.max(0, (now - this.lastSnapshotAt) / 1000);
        const localProgress = this.lastSnapshotProgressSeconds + elapsedSeconds;
        const serverDeltaFromLast = serverProgress - this.lastServerProgress;

        if (serverDeltaFromLast < -this.SERVER_SEEK_BACK_THRESHOLD) {
          console.log(`[Jellyfin] Backward seek detected. Syncing (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
          progressSeconds = serverProgress;
          correctedFromServer = true;
          this.lastServerProgress = serverProgress;
          this.lastServerProgressAdvancedAt = now;
          this.persistentBackwardDriftCount = 0;
        } else if (serverDeltaFromLast <= 0.01) {
          const staleSeconds = (now - this.lastServerProgressAdvancedAt) / 1000;
          if (staleSeconds >= this.SERVER_STALL_TIMEOUT_SECONDS) {
            console.log(`[Jellyfin] Playback stalled at ${serverProgress.toFixed(2)}s. Re-syncing.`);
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
            console.log(`[Jellyfin] Forward drift detected. Correcting (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
            progressSeconds = serverProgress;
            correctedFromServer = true;
            this.persistentBackwardDriftCount = 0;
          } else if (backwardDrift > this.BACKWARD_JUMP_THRESHOLD) {
            console.log(`[Jellyfin] Large backward drift detected. Correcting (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
            progressSeconds = serverProgress;
            correctedFromServer = true;
            this.persistentBackwardDriftCount = 0;
          } else if (backwardDrift > this.PERSISTENT_BACKWARD_DRIFT_THRESHOLD) {
            this.persistentBackwardDriftCount += 1;
            if (this.persistentBackwardDriftCount >= this.PERSISTENT_BACKWARD_POLLS) {
              console.log(`[Jellyfin] Persistent backward drift detected. Correcting (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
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
        this.fetchArtAsync(item, this.currentSong).catch(console.error);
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
      console.error('[Jellyfin] fetchCurrentTrack failed:', error);
      return this.currentSong.songID === '0' ? song_placeholder : this.currentSong;
    }
  }

  async fetchNextTrack(): Promise<Song | undefined> {
    if (this.nextQueueFullSong) {
      return this.nextQueueFullSong;
    }

    const nextId = this.nextQueueItemId;
    if (!nextId || !this.baseUrl || !this.accessToken) {
      return undefined;
    }

    if (this.nextTrackCache.has(nextId)) {
      return this.nextTrackCache.get(nextId) ?? undefined;
    }

    try {
      const path = this.userId
        ? `/Users/${encodeURIComponent(this.userId)}/Items/${encodeURIComponent(nextId)}`
        : `/Items/${encodeURIComponent(nextId)}`;
      const response = await fetchWithTimeout(
        `${this.baseUrl}${path}`,
        { method: 'GET', headers: this.buildHeaders() },
        NOW_PLAYING_TIMEOUT_MS,
      );

      if (!response.ok) {
        this.nextTrackCache.set(nextId, null);
        return undefined;
      }

      const item = (await response.json().catch(() => null)) as JellyfinNowPlayingItem | null;
      const nextSong = item ? songFromJellyfinItem(item) : undefined;
      this.nextTrackCache.set(nextId, nextSong ?? null);
      return nextSong;
    } catch {
      return undefined;
    }
  }

  supportsControl(): boolean {
    return this.selectedCanControl;
  }

  private async sendControl(
    command: 'Pause' | 'Unpause' | 'NextTrack' | 'PreviousTrack',
  ): Promise<void> {
    if (!this.selectedCanControl || !this.selectedSessionId || !this.baseUrl || !this.accessToken) {
      console.log(`[Jellyfin] ${command} ignored — the selected player is not remote-controllable.`);
      return;
    }

    try {
      const response = await fetchWithTimeout(
        `${this.baseUrl}/Sessions/${encodeURIComponent(this.selectedSessionId)}/Playing/${command}`,
        { method: 'POST', headers: this.buildHeaders() },
        CONTROL_TIMEOUT_MS,
      );

      if (!response.ok) {
        console.error(`[Jellyfin] ${command} failed: HTTP ${response.status}`);
        return;
      }

      if (command === 'Pause') this.currentSong.addisPlaying(false);
      if (command === 'Unpause') this.currentSong.addisPlaying(true);
    } catch (error) {
      console.error(`[Jellyfin] ${command} failed:`, error);
    }
  }

  async song_Pause() {
    await this.sendControl('Pause');
  }

  async song_Play() {
    await this.sendControl('Unpause');
  }

  async song_Back() {
    await this.sendControl('PreviousTrack');
  }

  async song_Forward() {
    await this.sendControl('NextTrack');
  }

  private async fetchArtAsync(item: JellyfinNowPlayingItem, song: Song): Promise<void> {
    try {
      if (!this.baseUrl || !this.accessToken) return;

      const candidatePaths: string[] = [];
      if (item.ImageTags?.Primary && item.Id) {
        candidatePaths.push(
          `/Items/${encodeURIComponent(item.Id)}/Images/Primary?tag=${encodeURIComponent(item.ImageTags.Primary)}&maxWidth=300&maxHeight=300`,
        );
      }
      if (item.AlbumId) {
        const tagPart = item.AlbumPrimaryImageTag
          ? `tag=${encodeURIComponent(item.AlbumPrimaryImageTag)}&`
          : '';
        candidatePaths.push(
          `/Items/${encodeURIComponent(item.AlbumId)}/Images/Primary?${tagPart}maxWidth=300&maxHeight=300`,
        );
      }
      if (!item.ImageTags?.Primary && item.Id) {
        candidatePaths.push(
          `/Items/${encodeURIComponent(item.Id)}/Images/Primary?maxWidth=300&maxHeight=300`,
        );
      }

      let imageBlob: Blob | null = null;
      for (const path of candidatePaths) {
        const response = await fetchWithTimeout(
          `${this.baseUrl}${path}`,
          {
            method: 'GET',
            headers: {
              Authorization: buildJellyfinAuthHeader(this.deviceId || 'evenhub', this.accessToken),
            },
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
        console.log(`[Jellyfin] Art ready for: ${song.title}`);
      }
    } catch (error) {
      console.error('[Jellyfin] Art fetch failed:', error);
    }
  }
}

const jellyfinModel = new JellyfinModel();
export default jellyfinModel;
