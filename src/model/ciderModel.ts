import Song, { song_placeholder } from './songModel';
import { downloadImageAsGrayscalePng, downloadImage } from './imageModel';
import { storage } from '../utils/storage';
import playbackOffsetModel from './playbackOffsetModel';

function clampProgress(seconds: number, durationSeconds: number): number {
  const clamped = durationSeconds > 0 ? Math.min(seconds, durationSeconds) : seconds;
  return Math.max(0, clamped);
}

export type CiderArtwork = {
  url?: string;
  width?: number;
  height?: number;
};

export type CiderPlayParams = {
  id?: string;
  catalogId?: string;
  kind?: string;
  isLibrary?: boolean;
};

export type CiderTrackInfo = {
  id?: string;
  songId?: string;
  catalogId?: string;
  name?: string;
  title?: string;
  artistName?: string;
  albumName?: string;
  collectionName?: string;
  album?: string | { name?: string; attributes?: { name?: string } };
  durationInMillis?: number;
  currentPlaybackTime?: number;
  remainingTime?: number;
  isPlaying?: boolean;
  artwork?: CiderArtwork;
  playParams?: CiderPlayParams;
  attributes?: {
    name?: string;
    artistName?: string;
    albumName?: string;
    durationInMillis?: number;
    artwork?: CiderArtwork;
    playParams?: CiderPlayParams;
  };
  relationships?: {
    albums?: {
      data?: Array<{ attributes?: { name?: string } }>;
    };
  };
  container?: {
    name?: string;
    type?: string;
    kind?: string;
    attributes?: { name?: string };
  };
};

type CiderV1NowPlayingResponse = {
  status?: string;
  info?: CiderTrackInfo | null;
  item?: CiderTrackInfo | null;
};

type CiderV1IsPlayingResponse = {
  status?: string;
  is_playing?: boolean;
  isPlaying?: boolean;
};

type CiderV2PlaybackResponse = {
  data?: {
    state?: string;
    nowPlaying?: CiderTrackInfo | null;
    time?: {
      currentTime?: number;
      duration?: number;
      remaining?: number;
    };
  };
};

type CiderQueueItem = {
  id?: string;
  attributes?: {
    name?: string;
    artistName?: string;
    albumName?: string;
    durationInMillis?: number;
    playParams?: CiderPlayParams;
  };
  state?: {
    isPlaying?: boolean;
    isCurrent?: boolean;
  };
  _state?: {
    current?: number;
  };
};

type CiderQueueResponse =
  | CiderQueueItem[]
  | {
      data?: CiderQueueItem[];
    };

export type CiderValidationResult =
  | { ok: true; normalizedBaseUrl: string }
  | { ok: false; error: string; invalidField: 'url' | 'token' | 'all' };

class CiderAuthError extends Error {
  readonly invalidField: 'url' | 'token' | 'all';

  constructor(message: string, invalidField: 'url' | 'token' | 'all') {
    super(message);
    this.invalidField = invalidField;
  }
}

const AUTH_VALIDATION_TIMEOUT_MS = 15000;
const NOW_PLAYING_TIMEOUT_MS = 5000;
const CONTROL_TIMEOUT_MS = 5000;

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower.endsWith('.local')) {
    return true;
  }
  if (/^10\./.test(lower) || /^192\.168\./.test(lower)) {
    return true;
  }
  const match172 = lower.match(/^172\.(\d+)\./);
  if (match172) {
    const second = Number(match172[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function normalizeCiderBaseUrl(baseUrl: string): string {
  let normalized = baseUrl
    .trim()
    .replace(/\/api\/v[12](?:\/.*)?$/i, '');

  if (!normalized) {
    return '';
  }

  // Reject bare schemes like "http://" before stripping trailing slashes
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/?\/?$/.test(normalized)) {
    return normalized;
  }

  normalized = normalized.replace(/\/+$/, '');

  // Allow users to enter just "192.168.1.10", "192.168.1.10:10767", or "pc.tail.ts.net"
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(normalized)) {
    const hostPart = normalized.split('/')[0].split(':')[0].toLowerCase();
    const scheme = hostPart.endsWith('.ts.net') ? 'https://' : 'http://';
    normalized = `${scheme}${normalized}`;
  }

  try {
    const parsed = new URL(normalized);
    // Default to Cider's port 10767 for plain HTTP / local hosts when no port was supplied
    if (!parsed.port && parsed.protocol === 'http:' && !parsed.hostname.endsWith('.ts.net')) {
      parsed.port = '10767';
      normalized = parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // Let validateCredentials report invalid URL syntax
  }

  return normalized;
}

function buildHeaders(apiToken: string, extraHeaders: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extraHeaders };
  const trimmedToken = apiToken.trim();
  if (trimmedToken) {
    headers.apptoken = trimmedToken;
  }
  return headers;
}

export function formatCiderArtworkUrl(rawUrl: string | undefined, size = 300): string {
  if (!rawUrl) return '';
  return rawUrl
    .replace(/\{w\}/g, String(size))
    .replace(/\{h\}/g, String(size));
}

function extractTrackMetadata(info: CiderTrackInfo): {
  title: string;
  artist: string;
  album: string;
  catalogId?: string;
  durationInMillis?: number;
  artworkUrl?: string;
  playParams?: CiderPlayParams;
} {
  const attrs = info.attributes;
  const title = (info.name || info.title || attrs?.name || '').trim();
  const artist = (info.artistName || attrs?.artistName || '').trim();
  const rawAlbumObj = typeof info.album === 'object' && info.album !== null ? info.album : undefined;
  const containerAlbum = (info.container?.type === 'albums' || info.container?.kind === 'album')
    ? (info.container.attributes?.name || info.container.name)
    : undefined;
  const album = (info.albumName
    || attrs?.albumName
    || (typeof info.album === 'string' ? info.album : undefined)
    || rawAlbumObj?.name
    || rawAlbumObj?.attributes?.name
    || info.relationships?.albums?.data?.[0]?.attributes?.name
    || info.collectionName
    || containerAlbum
    || '').trim();

  const playParams = info.playParams ?? attrs?.playParams;
  const catalogId = playParams?.catalogId || info.catalogId || info.songId || playParams?.id || info.id;

  return {
    title,
    artist,
    album,
    catalogId,
    durationInMillis: info.durationInMillis ?? attrs?.durationInMillis,
    artworkUrl: info.artwork?.url ?? attrs?.artwork?.url,
    playParams,
  };
}

function deriveTrackId(info: CiderTrackInfo): string {
  const meta = extractTrackMetadata(info);
  if (meta.catalogId) {
    return meta.catalogId;
  }
  const name = meta.title;
  const artist = meta.artist;
  const album = meta.album;
  if (!name && !artist) {
    return '0';
  }
  return `${name}::${artist}::${album}`;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<{ response: Response; data: T | null }> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);

  try {
    const fetchOptions: RequestInit = { signal: abort.signal };
    if (options.method && options.method !== 'GET') {
      fetchOptions.method = options.method;
    }
    if (options.headers && Object.keys(options.headers as Record<string, string>).length > 0) {
      fetchOptions.headers = options.headers;
    }
    if (options.body !== undefined) {
      fetchOptions.body = options.body;
    }

    const response = await fetch(url, fetchOptions);
    const data = (await response.json().catch(() => null)) as T | null;
    return { response, data };
  } finally {
    clearTimeout(timer);
  }
}

function isValidV1NowPlayingPayload(data: unknown): data is CiderV1NowPlayingResponse {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const record = data as Record<string, unknown>;
  return typeof record.status === 'string' || 'info' in record;
}

function isValidV2PlaybackPayload(data: unknown): data is CiderV2PlaybackResponse {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const record = data as Record<string, unknown>;
  return typeof record.data === 'object' && record.data !== null;
}

async function validateCiderEndpoint(
  baseUrl: string,
  apiToken: string,
  timeoutMs: number,
): Promise<'v1' | 'v2'> {
  const headers = buildHeaders(apiToken);

  const v1 = await fetchJsonWithTimeout<CiderV1NowPlayingResponse>(
    `${baseUrl}/api/v1/playback/now-playing`,
    { method: 'GET', headers },
    timeoutMs,
  );

  if (v1.response.status === 401 || v1.response.status === 403) {
    throw new CiderAuthError(
      'Invalid or missing Cider API token. Check Manage External Application Access in Cider.',
      'token',
    );
  }

  if (v1.response.ok) {
    if (!isValidV1NowPlayingPayload(v1.data)) {
      throw new CiderAuthError('Server did not return a valid Cider API response.', 'url');
    }
    return 'v1';
  }

  if (v1.response.status !== 404) {
    throw new CiderAuthError(`Cider returned HTTP ${v1.response.status}.`, 'url');
  }

  // Fallback check for Cider API v2
  const v2 = await fetchJsonWithTimeout<CiderV2PlaybackResponse>(
    `${baseUrl}/api/v2/playback`,
    { method: 'GET', headers },
    timeoutMs,
  );

  if (v2.response.status === 401 || v2.response.status === 403) {
    throw new CiderAuthError(
      'Invalid or missing Cider API token. Check Manage External Application Access in Cider.',
      'token',
    );
  }

  if (v2.response.status === 404) {
    throw new CiderAuthError(
      'Cider API not found at this URL (404). Make sure External Application Access is enabled.',
      'url',
    );
  }

  if (!v2.response.ok) {
    throw new CiderAuthError(`Cider returned HTTP ${v2.response.status}.`, 'url');
  }

  if (!isValidV2PlaybackPayload(v2.data)) {
    throw new CiderAuthError('Server did not return a valid Cider API response.', 'url');
  }

  return 'v2';
}

class CiderModel {
  private baseUrl = '';
  private apiToken = '';
  private apiVersion: 'v1' | 'v2' = 'v1';
  private storefront = '';
  private catalogIdsBySongId = new Map<string, string>();
  private albumsBySongId = new Map<string, string>();
  private albumLookupsInFlight = new Set<string>();

  currentSong = new Song();
  private lastSnapshotAt = 0;
  private lastSnapshotSongID = '0';
  private lastSnapshotProgressSeconds = 0;
  private lastSnapshotIsPlaying = false;
  private lastServerProgress = 0;
  private lastServerProgressAdvancedAt = 0;
  private persistentBackwardDriftCount = 0;
  private lastWrittenDisplayProgress = 0;
  private lastAppliedOffsetSeconds = 0;

  // Cider's MusicKit playback time commonly updates in discrete ~0.25s-1s steps
  // or lags behind local playback. Avoid snapping backwards on quantized ticks
  // while still reacting quickly to real seeks, stalls, or sustained drift.
  private readonly FORWARD_DRIFT_THRESHOLD = 0.45;
  private readonly BACKWARD_JUMP_THRESHOLD = 2.0;
  private readonly PERSISTENT_BACKWARD_DRIFT_THRESHOLD = 0.75;
  private readonly PERSISTENT_BACKWARD_POLLS = 4;
  private readonly SERVER_SEEK_BACK_THRESHOLD = 0.5;
  private readonly SERVER_STALL_TIMEOUT_SECONDS = 2.5;

  async init(): Promise<boolean> {
    this.baseUrl = normalizeCiderBaseUrl((await storage.getItem('cider_base_url')) ?? '');
    this.apiToken = (await storage.getItem('cider_api_token')) ?? '';
    this.apiVersion = 'v1';
    this.storefront = '';
    this.lastSnapshotAt = 0;
    this.lastSnapshotSongID = '0';
    this.lastSnapshotProgressSeconds = 0;
    this.lastSnapshotIsPlaying = false;
    this.lastServerProgress = 0;
    this.lastServerProgressAdvancedAt = 0;
    this.persistentBackwardDriftCount = 0;
    this.lastWrittenDisplayProgress = 0;
    this.lastAppliedOffsetSeconds = 0;

    const isConfigured = Boolean(this.baseUrl);
    const popup = document.getElementById('spotify-auth-popup');
    if (popup) {
      popup.style.display = isConfigured ? 'none' : 'flex';
    }

    return isConfigured;
  }

  async validateCredentials(baseUrl: string, apiToken: string): Promise<CiderValidationResult> {
    const normalizedBaseUrl = normalizeCiderBaseUrl(baseUrl);

    if (!normalizedBaseUrl) {
      return {
        ok: false,
        error: 'Please provide your Cider IP or URL (for example 192.168.1.10:10767).',
        invalidField: 'url',
      };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(normalizedBaseUrl);
    } catch {
      return {
        ok: false,
        error: 'Invalid Cider server URL. Example: pc.tailnet.ts.net or 192.168.1.10:10767',
        invalidField: 'url',
      };
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return {
        ok: false,
        error: 'Cider server URL must use http:// or https://.',
        invalidField: 'url',
      };
    }

    try {
      await validateCiderEndpoint(normalizedBaseUrl, apiToken, AUTH_VALIDATION_TIMEOUT_MS);
      return { ok: true, normalizedBaseUrl };
    } catch (error) {
      if (error instanceof CiderAuthError) {
        return {
          ok: false,
          error: error.message,
          invalidField: error.invalidField,
        };
      }
      const targetUrl = `${normalizedBaseUrl}/api/v1/playback/now-playing`;
      const isLocalTarget = isPrivateOrLocalHostname(parsedUrl.hostname);
      if (error instanceof Error && error.name === 'AbortError') {
        console.error(`[Cider] Validation timed out for ${targetUrl}`);
        const hint = isLocalTarget
          ? ' Cider binds to 127.0.0.1 by default—make sure Cider allows external/LAN connections, port 10767 is open in your firewall, and use http:// (not https://) for local IPs.'
          : ' Check that Cider is reachable on that host/port.';
        return {
          ok: false,
          error: `Connection timed out reaching ${targetUrl}.${hint}`,
          invalidField: 'url',
        };
      }
      console.error(`[Cider] Validation failed for ${targetUrl}:`, error);
      const detail = error instanceof Error && error.message
        ? ` (${error.name}: ${error.message})`
        : '';
      const isMixedContent = typeof window !== 'undefined'
        && window.location?.protocol === 'https:'
        && parsedUrl.protocol === 'http:';
      const hint = isMixedContent
        ? ' This page is loaded over https://, which blocks http:// local IPs—use Tailscale HTTPS or the packed app.'
        : isLocalTarget && parsedUrl.protocol === 'https:'
          ? ' Local IPs use http://, not https://.'
          : '';
      return {
        ok: false,
        error: `Could not reach ${targetUrl}${detail}.${hint}`,
        invalidField: 'url',
      };
    }
  }

  getCatalogId(songID: string): string | undefined {
    return this.catalogIdsBySongId.get(songID);
  }

  private async fetchNowPlayingState(): Promise<{
    info: CiderTrackInfo | null;
    isPlaying: boolean | null;
    serverProgress: number | null;
    durationSeconds: number;
  }> {
    const headers = buildHeaders(this.apiToken);

    if (this.apiVersion === 'v1') {
      const [nowPlayingRes, isPlayingRes] = await Promise.all([
        fetchJsonWithTimeout<CiderV1NowPlayingResponse>(
          `${this.baseUrl}/api/v1/playback/now-playing`,
          { method: 'GET', headers },
          NOW_PLAYING_TIMEOUT_MS,
        ),
        fetchJsonWithTimeout<CiderV1IsPlayingResponse>(
          `${this.baseUrl}/api/v1/playback/is-playing`,
          { method: 'GET', headers },
          NOW_PLAYING_TIMEOUT_MS,
        ).catch(() => null),
      ]);

      if (nowPlayingRes.response.status === 404) {
        this.apiVersion = 'v2';
      } else {
        if (!nowPlayingRes.response.ok) {
          throw new Error(`Cider now-playing HTTP ${nowPlayingRes.response.status}`);
        }
        const info = nowPlayingRes.data?.info ?? nowPlayingRes.data?.item ?? null;
        const isPlayingFromEndpoint = isPlayingRes?.response.ok
          ? (isPlayingRes.data?.is_playing ?? isPlayingRes.data?.isPlaying)
          : undefined;
        const rawIsPlaying = isPlayingFromEndpoint ?? info?.isPlaying;
        const isPlaying = typeof rawIsPlaying === 'boolean' ? rawIsPlaying : null;
        const meta = info ? extractTrackMetadata(info) : null;
        const durationSeconds = meta?.durationInMillis
          ? meta.durationInMillis / 1000
          : 0;
        const rawTime = info?.currentPlaybackTime;
        const serverProgress = typeof rawTime === 'number' && Number.isFinite(rawTime) ? rawTime : null;
        return { info, isPlaying, serverProgress, durationSeconds };
      }
    }

    const v2Res = await fetchJsonWithTimeout<CiderV2PlaybackResponse>(
      `${this.baseUrl}/api/v2/playback`,
      { method: 'GET', headers },
      NOW_PLAYING_TIMEOUT_MS,
    );
    if (!v2Res.response.ok) {
      throw new Error(`Cider v2 playback HTTP ${v2Res.response.status}`);
    }

    const payload = v2Res.data?.data;
    const info = payload?.nowPlaying ?? null;
    const isPlaying = payload?.state !== undefined
      ? payload.state === 'playing'
      : typeof info?.isPlaying === 'boolean'
        ? info.isPlaying
        : null;
    const durationSeconds = payload?.time?.duration
      ?? (info?.durationInMillis ? info.durationInMillis / 1000 : 0);
    const rawTime = payload?.time?.currentTime ?? info?.currentPlaybackTime;
    const serverProgress = typeof rawTime === 'number' && Number.isFinite(rawTime) ? rawTime : null;
    return { info, isPlaying, serverProgress, durationSeconds };
  }

  async fetchCurrentTrack(): Promise<Song> {
    if (!this.baseUrl) {
      return song_placeholder;
    }

    try {
      const { info, isPlaying: rawIsPlaying, serverProgress, durationSeconds } = await this.fetchNowPlayingState();

      const meta = info ? extractTrackMetadata(info) : null;

      if (!info || !meta?.title) {
        if (this.currentSong.songID !== '0') {
          this.currentSong.addisPlaying(false);
          this.lastSnapshotIsPlaying = false;
          return this.currentSong;
        }
        return song_placeholder;
      }

      const songID = deriveTrackId(info);
      const catalogId = meta.catalogId;
      if (catalogId) {
        this.catalogIdsBySongId.set(songID, catalogId);
      }

      const resolvedAlbum = meta.album || this.albumsBySongId.get(songID) || '';
      if (meta.album) {
        this.albumsBySongId.set(songID, meta.album);
      }

      const song = new Song();
      song.addID(songID);
      song.addTitle(meta.title || 'Unknown Title');
      song.addArtist(meta.artist || 'Unknown Artist');
      song.addFeatures([]);
      song.addAlbum(resolvedAlbum);
      song.addDurationSeconds(durationSeconds);

      const now = performance.now();
      const sameTrack = song.songID === this.lastSnapshotSongID && this.lastSnapshotSongID !== '0';
      const isPlaying = rawIsPlaying ?? (sameTrack ? this.lastSnapshotIsPlaying : false);
      const playbackStateChanged = isPlaying !== this.lastSnapshotIsPlaying;

      let progressSeconds = serverProgress ?? (sameTrack ? this.lastSnapshotProgressSeconds : 0);
      let correctedFromServer = false;

      if (sameTrack && this.lastSnapshotAt > 0 && !playbackStateChanged && isPlaying) {
        const elapsedSeconds = Math.max(0, (now - this.lastSnapshotAt) / 1000);
        const localProgress = this.lastSnapshotProgressSeconds + elapsedSeconds;

        if (serverProgress === null) {
          progressSeconds = localProgress;
        } else {
          const serverDeltaFromLast = serverProgress - this.lastServerProgress;

          if (serverDeltaFromLast < -this.SERVER_SEEK_BACK_THRESHOLD) {
            console.log(`[Cider] Backward seek detected. Syncing (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
            progressSeconds = serverProgress;
            correctedFromServer = true;
            this.lastServerProgress = serverProgress;
            this.lastServerProgressAdvancedAt = now;
            this.persistentBackwardDriftCount = 0;
          } else if (serverDeltaFromLast <= 0.01) {
            const staleSeconds = (now - this.lastServerProgressAdvancedAt) / 1000;
            if (staleSeconds >= this.SERVER_STALL_TIMEOUT_SECONDS) {
              console.log(`[Cider] Playback stalled at ${serverProgress.toFixed(2)}s. Re-syncing.`);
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
              console.log(`[Cider] Forward drift detected. Correcting (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
              progressSeconds = serverProgress;
              correctedFromServer = true;
              this.persistentBackwardDriftCount = 0;
            } else if (backwardDrift > this.BACKWARD_JUMP_THRESHOLD) {
              console.log(`[Cider] Large backward drift detected. Correcting (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
              progressSeconds = serverProgress;
              correctedFromServer = true;
              this.persistentBackwardDriftCount = 0;
            } else if (backwardDrift > this.PERSISTENT_BACKWARD_DRIFT_THRESHOLD) {
              this.persistentBackwardDriftCount += 1;
              if (this.persistentBackwardDriftCount >= this.PERSISTENT_BACKWARD_POLLS) {
                console.log(`[Cider] Persistent backward drift detected. Correcting (local: ${localProgress.toFixed(2)}s, server: ${serverProgress.toFixed(2)}s)`);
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
        }
      } else {
        this.lastServerProgress = progressSeconds;
        this.lastServerProgressAdvancedAt = now;
        this.persistentBackwardDriftCount = 0;
      }

      if (song.durationSeconds > 0) {
        progressSeconds = Math.min(progressSeconds, song.durationSeconds);
      }

      const offsetSeconds = playbackOffsetModel.getOffsetSeconds();
      const displayProgressSeconds = clampProgress(
        progressSeconds + offsetSeconds,
        song.durationSeconds,
      );

      song.addProgressSeconds(displayProgressSeconds);
      song.addisPlaying(isPlaying);
      song.addChangedState(song.songID !== this.currentSong.songID);

      if (!sameTrack) {
        this.currentSong = song;
        this.lastWrittenDisplayProgress = displayProgressSeconds;
        const artworkUrl = formatCiderArtworkUrl(meta.artworkUrl, 300);
        if (artworkUrl) {
          this.fetchArtAsync(artworkUrl, this.currentSong).catch(console.error);
        }
        if (!resolvedAlbum) {
          this.fetchAlbumAsync(songID, catalogId, this.currentSong, info).catch(console.error);
        }
      } else {
        this.currentSong.addTitle(song.title);
        this.currentSong.addArtist(song.artist);
        this.currentSong.addFeatures(song.features);
        this.currentSong.addAlbum(resolvedAlbum || this.currentSong.album);
        this.currentSong.addDurationSeconds(song.durationSeconds);
        const pollQuickActive = this.currentSong.progressSeconds !== this.lastWrittenDisplayProgress;
        const offsetChanged = offsetSeconds !== this.lastAppliedOffsetSeconds;
        if (
          correctedFromServer ||
          !isPlaying ||
          playbackStateChanged ||
          offsetChanged ||
          !pollQuickActive ||
          Math.abs(displayProgressSeconds - this.currentSong.progressSeconds) >= 0.1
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
      console.error('[Cider] fetchCurrentTrack failed:', error);
      return this.currentSong.songID === '0' ? song_placeholder : this.currentSong;
    }
  }

  async fetchNextTrack(): Promise<Song | undefined> {
    if (!this.baseUrl) return undefined;

    try {
      const headers = buildHeaders(this.apiToken);
      const endpoint = this.apiVersion === 'v2'
        ? `${this.baseUrl}/api/v2/queue`
        : `${this.baseUrl}/api/v1/playback/queue`;

      const { response, data } = await fetchJsonWithTimeout<CiderQueueResponse>(
        endpoint,
        { method: 'GET', headers },
        NOW_PLAYING_TIMEOUT_MS,
      );

      if (!response.ok || !data) {
        return undefined;
      }

      const items = Array.isArray(data) ? data : (data.data ?? []);
      if (items.length === 0) {
        return undefined;
      }

      let currentIndex = items.findIndex(item => item.state?.isCurrent === true);
      if (currentIndex === -1 && this.currentSong.songID !== '0') {
        currentIndex = items.findIndex(item => {
          const itemId = item.attributes?.playParams?.catalogId
            || item.attributes?.playParams?.id
            || item.id;
          return itemId === this.currentSong.songID
            || (item.attributes?.name === this.currentSong.title
              && item.attributes?.artistName === this.currentSong.artist);
        });
      }

      const nextItem = currentIndex >= 0 ? items[currentIndex + 1] : items[0];
      const attrs = nextItem?.attributes;
      if (!attrs?.name) {
        return undefined;
      }

      const nextId = attrs.playParams?.catalogId
        || attrs.playParams?.id
        || nextItem.id
        || `${attrs.name}::${attrs.artistName ?? ''}::${attrs.albumName ?? ''}`;
      const catalogId = attrs.playParams?.catalogId || attrs.playParams?.id;
      if (catalogId) {
        this.catalogIdsBySongId.set(nextId, catalogId);
      }

      if (nextId === this.currentSong.songID) {
        return undefined;
      }

      const nextSong = new Song();
      nextSong.addID(nextId);
      nextSong.addTitle(attrs.name);
      nextSong.addArtist(attrs.artistName ?? 'Unknown Artist');
      nextSong.addFeatures([]);
      nextSong.addAlbum(attrs.albumName ?? '');
      nextSong.addDurationSeconds(attrs.durationInMillis ? attrs.durationInMillis / 1000 : 0);
      return nextSong;
    } catch {
      return undefined;
    }
  }

  supportsControl(): boolean {
    return true;
  }

  private async sendControl(command: 'play' | 'pause' | 'next' | 'previous'): Promise<void> {
    if (!this.baseUrl) return;

    const headers = buildHeaders(this.apiToken);
    const pathPrefix = this.apiVersion === 'v2' ? '/api/v2/playback' : '/api/v1/playback';

    try {
      const { response } = await fetchJsonWithTimeout<unknown>(
        `${this.baseUrl}${pathPrefix}/${command}`,
        { method: 'POST', headers },
        CONTROL_TIMEOUT_MS,
      );

      if (!response.ok) {
        console.error(`[Cider] ${command} failed: HTTP ${response.status}`);
        return;
      }

      if (command === 'pause') this.currentSong.addisPlaying(false);
      if (command === 'play') this.currentSong.addisPlaying(true);
    } catch (error) {
      console.error(`[Cider] ${command} failed:`, error);
    }
  }

  async song_Pause() {
    await this.sendControl('pause');
  }

  async song_Play() {
    await this.sendControl('play');
  }

  async song_Back() {
    await this.sendControl('previous');
  }

  async song_Forward() {
    await this.sendControl('next');
  }

  /**
   * Executes an Apple Music API v3 path via Cider's local AMAPI proxy.
   */
  async runAmapiV3<T = unknown>(path: string): Promise<T | null> {
    if (!this.baseUrl) return null;

    const headers = buildHeaders(this.apiToken, { 'Content-Type': 'application/json' });
    const { response, data } = await fetchJsonWithTimeout<T>(
      `${this.baseUrl}/api/v1/amapi/run-v3`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ path, method: 'GET' }),
      },
      NOW_PLAYING_TIMEOUT_MS,
    );

    if (!response.ok || !data) {
      return null;
    }
    return data;
  }

  async getStorefront(): Promise<string> {
    if (this.storefront) {
      return this.storefront;
    }

    try {
      const res = await this.runAmapiV3<{ data?: Array<{ id?: string }> }>('/v1/me/storefront');
      const storefrontId = res?.data?.[0]?.id?.trim();
      if (storefrontId) {
        this.storefront = storefrontId;
        return storefrontId;
      }
    } catch (error) {
      console.warn('[Cider] Failed to detect storefront, defaulting to us:', error);
    }

    this.storefront = 'us';
    return 'us';
  }

  async fetchServerLyricsPayload(songID: string): Promise<{
    ttml?: string | null;
    lines?: Array<{ startTime?: number; time?: number; text?: string }>;
    text?: string;
    plainLyrics?: string;
    syncedLyrics?: string;
  } | null> {
    if (!this.baseUrl || !songID || songID === '0') {
      return null;
    }

    const catalogId = this.getCatalogId(songID) ?? songID;
    const isNumericCatalogId = /^\d+$/.test(catalogId);

    if (isNumericCatalogId) {
      const storefront = await this.getStorefront();
      for (const suffix of ['syllable-lyrics', 'lyrics']) {
        try {
          const amapiRes = await this.runAmapiV3<{
            data?: Array<{ attributes?: { ttml?: string } }>;
            results?: { data?: Array<{ attributes?: { ttml?: string } }> };
          }>(`/v1/catalog/${encodeURIComponent(storefront)}/songs/${encodeURIComponent(catalogId)}/${suffix}`);

          const ttml = amapiRes?.data?.[0]?.attributes?.ttml
            ?? amapiRes?.results?.data?.[0]?.attributes?.ttml;
          if (ttml) {
            return { ttml };
          }
        } catch {
          // Try fallback endpoint below
        }
      }
    }

    // Fallback to Cider v2 current lyrics endpoint if available
    try {
      const headers = buildHeaders(this.apiToken);
      const { response, data } = await fetchJsonWithTimeout<{
        data?: {
          ttml?: string;
          lines?: Array<{ startTime?: number; time?: number; text?: string }>;
          text?: string;
          plainLyrics?: string;
          syncedLyrics?: string;
        };
        ttml?: string;
        lines?: Array<{ startTime?: number; time?: number; text?: string }>;
        text?: string;
        plainLyrics?: string;
        syncedLyrics?: string;
      }>(`${this.baseUrl}/api/v2/lyrics/current`, { method: 'GET', headers }, NOW_PLAYING_TIMEOUT_MS);

      if (response.ok && data) {
        return data.data ?? data;
      }
    } catch {
      // Ignore fallback errors; caller falls back to Lrcmux
    }

    return null;
  }

  private async fetchAlbumAsync(
    songID: string,
    catalogId: string | undefined,
    song: Song,
    rawInfo?: CiderTrackInfo,
  ): Promise<void> {
    if (this.albumLookupsInFlight.has(songID) || this.albumsBySongId.has(songID)) {
      return;
    }
    this.albumLookupsInFlight.add(songID);
    try {
      let albumName = '';

      // 1. Check active queue entry (works for both catalog and local/library tracks)
      try {
        const headers = buildHeaders(this.apiToken);
        const endpoint = this.apiVersion === 'v2'
          ? `${this.baseUrl}/api/v2/queue`
          : `${this.baseUrl}/api/v1/playback/queue`;
        const { response, data } = await fetchJsonWithTimeout<CiderQueueResponse>(
          endpoint,
          { method: 'GET', headers },
          NOW_PLAYING_TIMEOUT_MS,
        );
        if (response.ok && data) {
          const items = Array.isArray(data) ? data : (data.data ?? []);
          const currentItem = items.find(item => item.state?.isCurrent === true)
            ?? items.find(item => {
              const itemId = item.attributes?.playParams?.catalogId
                || item.attributes?.playParams?.id
                || item.id;
              return itemId === songID
                || (item.attributes?.name === song.title && item.attributes?.artistName === song.artist);
            });
          albumName = currentItem?.attributes?.albumName?.trim() ?? '';
        }
      } catch {
        // Queue lookup optional
      }

      // 2. Fallback to AMAPI catalog or library endpoint
      if (!albumName && catalogId) {
        const path = /^\d+$/.test(catalogId)
          ? `/v1/catalog/${encodeURIComponent(await this.getStorefront())}/songs/${encodeURIComponent(catalogId)}`
          : catalogId.startsWith('i.')
            ? `/v1/me/library/songs/${encodeURIComponent(catalogId)}?include=albums`
            : '';

        if (path) {
          const amapiRes = await this.runAmapiV3<{
            data?: Array<{
              attributes?: { albumName?: string };
              relationships?: { albums?: { data?: Array<{ attributes?: { name?: string } }> } };
            }>;
            results?: {
              data?: Array<{
                attributes?: { albumName?: string };
                relationships?: { albums?: { data?: Array<{ attributes?: { name?: string } }> } };
              }>;
            };
          }>(path);

          const entry = amapiRes?.data?.[0] ?? amapiRes?.results?.data?.[0];
          albumName = (entry?.attributes?.albumName
            ?? entry?.relationships?.albums?.data?.[0]?.attributes?.name
            ?? '').trim();
        }
      }

      if (albumName) {
        this.albumsBySongId.set(songID, albumName);
        if (this.currentSong === song) {
          song.addAlbum(albumName);
          console.log(`[Cider] Album resolved for ${song.title}: ${albumName}`);
        }
      } else if (rawInfo) {
        console.log('[Cider] Could not resolve album; now-playing info keys:', Object.keys(rawInfo));
      }
    } catch (error) {
      console.warn('[Cider] Album lookup failed:', error);
    } finally {
      this.albumLookupsInFlight.delete(songID);
    }
  }

  private async fetchArtAsync(url: string, song: Song): Promise<void> {
    try {
      const [raw, color] = await Promise.all([
        downloadImageAsGrayscalePng(url, 144, 144),
        downloadImage(url, 120, 120),
      ]);

      if (this.currentSong === song) {
        song.addArtRaw(raw);
        song.addArtColor(color);
        console.log(`[Cider] Art ready for: ${song.title}`);
      }
    } catch (error) {
      console.error('[Cider] Art fetch failed:', error);
    }
  }
}

const ciderModel = new CiderModel();
export default ciderModel;
