import Song from './songModel';
import spotifyPresenter from '../presenter/spotifyPresenter';
import ciderModel from './ciderModel';
import { buildJellyfinAuthHeader, normalizeJellyfinBaseUrl } from './jellyfinModel';
import { buildPlexHeaders, normalizePlexBaseUrl } from './plexModel';
import { storage } from '../utils/storage';
import { stripHtml } from '../capabilities/util';

type NavidromeCue = {
    start?: number;
    end?: number;
    value?: string;
};

type NavidromeCueLine = {
    index?: number;
    start?: number;
    end?: number;
    value?: string;
    cue?: NavidromeCue[];
};

type NavidromeStructuredLyricLine = {
    start?: number;
    value?: string;
};

type NavidromeStructuredLyrics = {
    kind?: string;
    synced?: boolean;
    line?: NavidromeStructuredLyricLine[];
    cueLine?: NavidromeCueLine[];
};

type NavidromeLyricsResponse = {
    'subsonic-response'?: {
        lyricsList?: {
            structuredLyrics?: NavidromeStructuredLyrics[];
        };
    };
};

type NavidromeLyricsList = NonNullable<NonNullable<NavidromeLyricsResponse['subsonic-response']>['lyricsList']>;

type LrcmuxWord = {
    start?: number;
    end?: number;
    text?: string;
};

type LrcmuxLine = {
    start?: number;
    end?: number;
    text?: string;
    words?: LrcmuxWord[] | null;
};

type LrcmuxResponse = {
    meta?: {
        level?: 'word' | 'line' | 'none';
    };
    lines?: LrcmuxLine[] | null;
};

type TimedLyricWord = {
    start?: number;
    text?: string;
};

const JELLYFIN_TICKS_PER_MS = 10_000;

type JellyfinLyricCue = {
    Position?: number;
    EndPosition?: number;
    Start?: number;
    End?: number;
    position?: number;
    endPosition?: number;
    start?: number;
    end?: number;
};

type JellyfinLyricSyllable = {
    Text?: string;
    Start?: number;
    End?: number;
    text?: string;
    start?: number;
    end?: number;
};

type JellyfinLyricLine = {
    Text?: string;
    Start?: number | null;
    End?: number | null;
    Cues?: JellyfinLyricCue[] | null;
    Syllables?: JellyfinLyricSyllable[] | null;
    text?: string;
    start?: number | null;
    end?: number | null;
    cues?: JellyfinLyricCue[] | null;
    syllables?: JellyfinLyricSyllable[] | null;
};

export type JellyfinLyricsResponse = {
    Metadata?: { IsSynced?: boolean };
    Lyrics?: JellyfinLyricLine[] | null;
    Tracks?: Array<{ Lyrics?: JellyfinLyricLine[] | null; Lines?: JellyfinLyricLine[] | null }> | null;
    lyrics?: JellyfinLyricLine[] | null;
};

type PlexStream = {
    id?: number | string;
    streamType?: number;
    format?: string;
    codec?: string;
    key?: string;
    timed?: boolean | string;
};

type PlexMetadataResponse = {
    MediaContainer?: {
        Metadata?: Array<{
            Media?: Array<{
                Part?: Array<{
                    Stream?: PlexStream[];
                }>;
            }>;
        }>;
    };
};

function buildNavidromeAuthParams(username: string, password: string): URLSearchParams {
    return new URLSearchParams({
        u: username,
        p: password,
        v: '1.16.1',
        c: 'evenhub',
        f: 'json',
    });
}

/** Formats milliseconds as an LRC timestamp tag, e.g. `[01:23.45]` or `<01:23.45>`. */
function formatLrcTimestamp(totalMilliseconds: number, brackets: '[]' | '<>'): string {
    const clamped = Math.max(0, Math.floor(totalMilliseconds));
    const minutes = Math.floor(clamped / 60000);
    const seconds = Math.floor((clamped % 60000) / 1000);
    const centiseconds = Math.floor((clamped % 1000) / 10);
    const timestamp = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centiseconds).padStart(2, '0')}`;
    return brackets === '[]' ? `[${timestamp}]` : `<${timestamp}>`;
}

function mergeTimedLyricSeparators(words: TimedLyricWord[]): Array<{ start: number; text: string }> {
    const mergedWords: Array<{ start: number; text: string }> = [];
    let leadingText = '';

    for (const word of words) {
        if (typeof word.start !== 'number') continue;

        const text = stripHtml(word.text ?? '');
        const trimmedText = text.trim();
        if (!trimmedText || /^\p{P}+$/u.test(trimmedText)) {
            if (mergedWords.length > 0) {
                mergedWords[mergedWords.length - 1].text += text;
            } else {
                leadingText += text;
            }
            continue;
        }

        mergedWords.push({ start: word.start, text: `${leadingText}${text}` });
        leadingText = '';
    }

    if (leadingText && mergedWords.length > 0) {
        mergedWords[mergedWords.length - 1].text += leadingText;
    }
    return mergedWords;
}

function alignTimedLyricWords(lineText: string, words: Array<{ start: number; text: string }>): string[] | null {
    if (!lineText || words.length === 0) return null;

    const alignedWords: string[] = [];
    let cursor = 0;
    for (const word of words) {
        const token = word.text.trim();
        if (!token) return null;

        const start = lineText.indexOf(token, cursor);
        if (start < 0) return null;
        const end = start + token.length;
        alignedWords.push(lineText.slice(cursor, end));
        cursor = end;
    }

    alignedWords[alignedWords.length - 1] += lineText.slice(cursor);
    return alignedWords;
}

/**
 * Builds an enhanced LRC line using the provider's line text as the canonical text,
 * preserving its exact spacing across timed words. If cues do not align, retain the
 * synced line text without word timing rather than emit malformed lyrics.
 *
 * When `end` is provided, a trailing timestamp marks when the final timed word finishes.
 */
function buildEnhancedLrcLine(start: number, value: string, cues: TimedLyricWord[] | undefined, end?: number): string {
    const lineTag = formatLrcTimestamp(start, '[]');
    const lineText = stripHtml(value);
    const timedWords = mergeTimedLyricSeparators(cues ?? []);
    const alignedWords = alignTimedLyricWords(lineText, timedWords);
    if (!alignedWords) return `${lineTag}${lineText}`;

    const wordTags = timedWords
        .map((word, index) => `${formatLrcTimestamp(word.start, '<>')}${alignedWords[index]}`)
        .join('');

    const endTag = typeof end === 'number' ? formatLrcTimestamp(end, '<>') : '';

    return `${lineTag}${wordTags}${endTag}`;
}

function lyricsFromLrcmux(data: LrcmuxResponse) {
    const lines = data.lines ?? [];
    const plainLyrics = lines.map(line => stripHtml(line.text ?? '')).join('\n');
    const syncedLines = lines
        .filter(line => typeof line.start === 'number')
        .map(line => buildEnhancedLrcLine(
            line.start!,
            line.text ?? '',
            line.words?.map(word => ({ start: word.start, text: word.text })) ?? undefined,
            line.end,
        ));

    return {
        plainLyrics: plainLyrics || null,
        syncedLyrics: syncedLines.length > 0 ? syncedLines.join('\n') : null,
    };
}

function lyricsFromStructuredLyricsList(lyricsList: NavidromeLyricsList | undefined) {
    const structuredLyrics = lyricsList?.structuredLyrics;
    if (!structuredLyrics || structuredLyrics.length === 0) {
        return { plainLyrics: null, syncedLyrics: null };
    }

    const firstLyrics = structuredLyrics[0];
    const cueLines = firstLyrics.cueLine;
    const lines: NavidromeStructuredLyricLine[] = firstLyrics.line ?? [];
    const isSynced = lines.some(line => typeof line.start === 'number');
    const plainLyrics = lines.map(line => stripHtml(line.value ?? '')).join('\n');

    // Prefer cueLine (word/syllable-level timing) when present — it carries the same
    // line text plus nested `cue` arrays for word-by-word timestamps.
    const syncedLyrics = cueLines && cueLines.length > 0
        ? cueLines
            .filter(cueLine => typeof cueLine.start === 'number')
            .map(cueLine => buildEnhancedLrcLine(
                cueLine.start!,
                cueLine.value ?? '',
                cueLine.cue?.map(cue => ({ start: cue.start, text: cue.value })),
                cueLine.end,
            ))
            .join('\n')
        : isSynced
            ? lines
                .map(line => {
                    if (typeof line.start !== 'number') {
                        return line.value ?? '';
                    }
                    return buildEnhancedLrcLine(line.start, line.value ?? '', undefined);
                })
                .join('\n')
            : null;

    return {
        plainLyrics: plainLyrics || null,
        syncedLyrics,
    };
}

function parseInlineEnhancedTags(rawText: string): {
    cleanText: string;
    cues?: TimedLyricWord[];
    endMs?: number;
} {
    const tagRegex = /<(\d+):(\d+(?:\.\d+)?)>/g;
    const matches = [...rawText.matchAll(tagRegex)];
    if (matches.length === 0) {
        return { cleanText: rawText };
    }

    const cues: TimedLyricWord[] = [];
    let endMs: number | undefined;
    const textParts: string[] = [];

    if (matches[0].index! > 0) {
        textParts.push(rawText.slice(0, matches[0].index!));
    }

    for (let i = 0; i < matches.length; i++) {
        const match = matches[i];
        const segmentStart = match.index! + match[0].length;
        const segmentEnd = i + 1 < matches.length ? matches[i + 1].index! : rawText.length;
        const segmentText = rawText.slice(segmentStart, segmentEnd);
        const tagMs = (parseInt(match[1], 10) * 60 + parseFloat(match[2])) * 1000;
        textParts.push(segmentText);

        if (segmentText.trim()) {
            cues.push({ start: tagMs, text: segmentText });
        } else if (i === matches.length - 1) {
            endMs = tagMs;
        }
    }

    return {
        cleanText: textParts.join(''),
        cues: cues.length > 0 ? cues : undefined,
        endMs,
    };
}

export function lyricsFromJellyfin(data: JellyfinLyricsResponse | null | undefined) {
    const lines = data?.Lyrics
        ?? data?.lyrics
        ?? data?.Tracks?.[0]?.Lyrics
        ?? data?.Tracks?.[0]?.Lines
        ?? [];

    if (!Array.isArray(lines) || lines.length === 0) {
        return { plainLyrics: null, syncedLyrics: null };
    }

    const parsedLines = lines.map(line => {
        const rawText = line.Text ?? line.text ?? '';
        const inline = parseInlineEnhancedTags(rawText);
        const startTicks = line.Start ?? line.start;
        const endTicks = line.End ?? line.end;
        const startMs = typeof startTicks === 'number' && Number.isFinite(startTicks)
            ? startTicks / JELLYFIN_TICKS_PER_MS
            : undefined;
        let endMs = typeof endTicks === 'number' && Number.isFinite(endTicks)
            ? endTicks / JELLYFIN_TICKS_PER_MS
            : inline.endMs;

        let cues: TimedLyricWord[] | undefined = inline.cues;

        const rawCues = line.Cues ?? line.cues;
        if (!cues && Array.isArray(rawCues) && rawCues.length > 0) {
            const cueWords: TimedLyricWord[] = [];
            for (const cue of rawCues) {
                const cueStartTicks = cue.Start ?? cue.start;
                const pos = cue.Position ?? cue.position;
                const endPos = cue.EndPosition ?? cue.endPosition;
                if (
                    typeof cueStartTicks === 'number' &&
                    Number.isFinite(cueStartTicks) &&
                    typeof pos === 'number' &&
                    typeof endPos === 'number' &&
                    endPos > pos
                ) {
                    cueWords.push({
                        start: cueStartTicks / JELLYFIN_TICKS_PER_MS,
                        text: rawText.slice(pos, endPos),
                    });
                    const cueEndTicks = cue.End ?? cue.end;
                    if (typeof cueEndTicks === 'number' && Number.isFinite(cueEndTicks)) {
                        endMs = cueEndTicks / JELLYFIN_TICKS_PER_MS;
                    }
                }
            }
            if (cueWords.length > 0) {
                cues = cueWords;
            }
        }

        const rawSyllables = line.Syllables ?? line.syllables;
        if (!cues && Array.isArray(rawSyllables) && rawSyllables.length > 0) {
            const syllableWords: TimedLyricWord[] = [];
            for (const syllable of rawSyllables) {
                const sylStartTicks = syllable.Start ?? syllable.start;
                const sylText = syllable.Text ?? syllable.text;
                if (typeof sylStartTicks === 'number' && Number.isFinite(sylStartTicks) && sylText) {
                    syllableWords.push({
                        start: sylStartTicks / JELLYFIN_TICKS_PER_MS,
                        text: sylText,
                    });
                    const sylEndTicks = syllable.End ?? syllable.end;
                    if (typeof sylEndTicks === 'number' && Number.isFinite(sylEndTicks)) {
                        endMs = sylEndTicks / JELLYFIN_TICKS_PER_MS;
                    }
                }
            }
            if (syllableWords.length > 0) {
                cues = syllableWords;
            }
        }

        return {
            cleanText: inline.cleanText,
            startMs,
            endMs,
            cues,
        };
    });

    const isSynced = parsedLines.some(line => typeof line.startMs === 'number');
    const plainLyrics = parsedLines.map(line => stripHtml(line.cleanText)).join('\n');

    const syncedLyrics = isSynced
        ? parsedLines
            .map(line => {
                if (typeof line.startMs !== 'number') {
                    return stripHtml(line.cleanText);
                }
                return buildEnhancedLrcLine(line.startMs, line.cleanText, line.cues, line.endMs);
            })
            .join('\n')
        : null;

    return {
        plainLyrics: plainLyrics || null,
        syncedLyrics,
    };
}

async function fetchLyricsFromJellyfin(song: Song | any) {
    const songID = song.songID || song.id;
    if (spotifyPresenter.getActiveSource() !== 'jellyfin' || !songID || songID === '0') {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    if ((await storage.getItem('jellyfin_use_server_lyrics')) === 'false') {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const baseUrl = normalizeJellyfinBaseUrl((await storage.getItem('jellyfin_base_url')) ?? '');
    const accessToken = (await storage.getItem('jellyfin_access_token')) ?? '';
    const deviceId = ((await storage.getItem('jellyfin_device_id')) ?? '').trim() || 'evenhub';

    if (!baseUrl || !accessToken) {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const response = await fetch(`${baseUrl}/Audio/${encodeURIComponent(songID)}/Lyrics`, {
        method: 'GET',
        headers: {
            Accept: 'application/json',
            Authorization: buildJellyfinAuthHeader(deviceId, accessToken),
        },
    });
    if (!response.ok) {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const data = (await response.json().catch(() => null)) as JellyfinLyricsResponse | null;
    const lyrics = lyricsFromJellyfin(data);
    return { ...lyrics, source: 'Jellyfin' as const };
}

export function lyricsFromPlexText(rawText: string) {
    if (!rawText || !rawText.trim()) {
        return { plainLyrics: null, syncedLyrics: null };
    }

    const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
    let offsetMs = 0;
    const syncedEntries: Array<{ startMs: number; lrcLine: string }> = [];
    const plainLines: string[] = [];

    for (const line of lines) {
        const offsetMatch = line.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i);
        if (offsetMatch) {
            const parsedOffset = parseInt(offsetMatch[1], 10);
            if (Number.isFinite(parsedOffset)) {
                offsetMs = parsedOffset;
            }
            continue;
        }

        // Skip LRC metadata header tags such as [ar:...], [ti:...], [al:...], [by:...]
        if (/^\s*\[[a-zA-Z]+:[^\]]*\]\s*$/.test(line)) {
            continue;
        }

        const timeTagMatches = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
        if (timeTagMatches.length > 0) {
            const textPart = line.replace(/\[(\d+):(\d+(?:\.\d+)?)\]/g, '');
            const inline = parseInlineEnhancedTags(textPart);
            const cleanText = stripHtml(inline.cleanText);
            plainLines.push(cleanText);

            for (const match of timeTagMatches) {
                const startMs = Math.max(
                    0,
                    (parseInt(match[1], 10) * 60 + parseFloat(match[2])) * 1000 - offsetMs,
                );
                const shiftedCues = inline.cues?.map(cue => ({
                    start: Math.max(0, (cue.start ?? 0) - offsetMs),
                    text: cue.text,
                }));
                const shiftedEndMs = typeof inline.endMs === 'number'
                    ? Math.max(0, inline.endMs - offsetMs)
                    : undefined;
                syncedEntries.push({
                    startMs,
                    lrcLine: buildEnhancedLrcLine(startMs, cleanText, shiftedCues, shiftedEndMs),
                });
            }
        } else {
            const cleanLine = stripHtml(line).trim();
            if (cleanLine) {
                plainLines.push(cleanLine);
            }
        }
    }

    syncedEntries.sort((a, b) => a.startMs - b.startMs);

    return {
        plainLyrics: plainLines.join('\n').trim() || null,
        syncedLyrics: syncedEntries.length > 0 ? syncedEntries.map(entry => entry.lrcLine).join('\n') : null,
    };
}

async function fetchLyricsFromPlex(song: Song | any) {
    const songID = song.songID || song.id;
    if (spotifyPresenter.getActiveSource() !== 'plex' || !songID || songID === '0') {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    if ((await storage.getItem('plex_use_server_lyrics')) === 'false') {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const baseUrl = normalizePlexBaseUrl((await storage.getItem('plex_base_url')) ?? '');
    const token = (await storage.getItem('plex_token')) ?? '';
    const clientId = ((await storage.getItem('plex_client_identifier')) ?? '').trim() || 'evenhub-plex';

    if (!baseUrl || !token) {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const headers = buildPlexHeaders(token, clientId);
    const metaResponse = await fetch(`${baseUrl}/library/metadata/${encodeURIComponent(songID)}`, {
        method: 'GET',
        headers,
    });
    if (!metaResponse.ok) {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const metaData = (await metaResponse.json().catch(() => null)) as PlexMetadataResponse | null;
    const streams: PlexStream[] = [];
    for (const media of metaData?.MediaContainer?.Metadata?.[0]?.Media ?? []) {
        for (const part of media.Part ?? []) {
            for (const stream of part.Stream ?? []) {
                if (stream.streamType === 4 && stream.key) {
                    streams.push(stream);
                }
            }
        }
    }

    if (streams.length === 0) {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const preferredStream =
        streams.find(s => s.timed === true || s.timed === '1' || s.format?.toLowerCase() === 'lrc' || s.codec?.toLowerCase() === 'lrc')
        ?? streams[0];

    const streamPath = preferredStream.key!.startsWith('/')
        ? preferredStream.key!
        : `/${preferredStream.key!}`;
    const streamResponse = await fetch(`${baseUrl}${streamPath}`, {
        method: 'GET',
        headers: {
            ...headers,
            Accept: 'text/plain, */*',
        },
    });
    if (!streamResponse.ok) {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const rawText = await streamResponse.text();
    const lyrics = lyricsFromPlexText(rawText);
    return { ...lyrics, source: 'Plex' as const };
}

async function fetchLyricsFromNavidrome(song: Song | any) {
    const songID = song.songID || song.id;
    if (spotifyPresenter.getActiveSource() !== 'navidrome' || songID === '0') {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    if ((await storage.getItem('navidrome_use_server_lyrics')) === 'false') {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const baseUrl = (await storage.getItem('navidrome_base_url')) ?? '';
    const username = (await storage.getItem('navidrome_username')) ?? '';
    const password = (await storage.getItem('navidrome_password')) ?? '';

    if (!baseUrl || !username || !password) {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const url = new URL(`${baseUrl.replace(/\/+$/, '')}/rest/getLyricsBySongId.view`);
    url.search = buildNavidromeAuthParams(username, password).toString();
    url.searchParams.set('id', songID);
    // Request word/syllable-level cue timing (OpenSubsonic songLyrics v2) when the server supports it.
    // Servers that don't understand this parameter simply ignore it and return v1 line-level data.
    url.searchParams.set('enhanced', 'true');

    const response = await fetch(url.toString());
    if (!response.ok) {
        return { plainLyrics: null, syncedLyrics: null };
    }

    const data = (await response.json()) as NavidromeLyricsResponse;
    const lyrics = lyricsFromStructuredLyricsList(data['subsonic-response']?.lyricsList);
    return { ...lyrics, source: 'local server' as const };
}

function decodeXmlEntities(text: string): string {
    return text
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;|&#39;/g, "'")
        .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
        .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function parseTtmlTimestampMs(raw: string | undefined): number | undefined {
    if (!raw) return undefined;
    const value = raw.trim();
    if (!value) return undefined;

    if (value.endsWith('ms')) {
        const ms = Number(value.slice(0, -2));
        return Number.isFinite(ms) ? ms : undefined;
    }

    if (value.endsWith('s')) {
        const seconds = Number(value.slice(0, -1));
        return Number.isFinite(seconds) ? seconds * 1000 : undefined;
    }

    const parts = value.split(':');
    if (parts.length === 1) {
        const seconds = Number(parts[0]);
        return Number.isFinite(seconds) ? seconds * 1000 : undefined;
    }
    if (parts.length === 2) {
        const minutes = Number(parts[0]);
        const seconds = Number(parts[1]);
        if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
            return (minutes * 60 + seconds) * 1000;
        }
        return undefined;
    }
    if (parts.length === 3) {
        const hours = Number(parts[0]);
        const minutes = Number(parts[1]);
        const seconds = Number(parts[2]);
        if (Number.isFinite(hours) && Number.isFinite(minutes) && Number.isFinite(seconds)) {
            return (hours * 3600 + minutes * 60 + seconds) * 1000;
        }
        return undefined;
    }
    return undefined;
}

function parseXmlAttr(attrs: string, name: string): string | undefined {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = attrs.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
    return match ? (match[1] ?? match[2]) : undefined;
}

function normalizeTtmlText(raw: string): string {
    return decodeXmlEntities(stripHtml(raw)).replace(/\s+/g, ' ').trim();
}

function extractLeafTimedSpans(innerXml: string): { cues: TimedLyricWord[]; lastEndMs?: number } {
    const cues: TimedLyricWord[] = [];
    let lastEndMs: number | undefined;
    const spanRegex = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
    let match: RegExpExecArray | null;

    while ((match = spanRegex.exec(innerXml)) !== null) {
        const attrs = match[1];
        const body = match[2];
        // Recurse if a wrapper span (e.g. ttm:role="x-bg") contains inner timed spans
        if (/<span\b/i.test(body)) {
            const nested = extractLeafTimedSpans(body);
            cues.push(...nested.cues);
            if (nested.lastEndMs !== undefined) {
                lastEndMs = nested.lastEndMs;
            }
            continue;
        }

        const start = parseTtmlTimestampMs(parseXmlAttr(attrs, 'begin'));
        const end = parseTtmlTimestampMs(parseXmlAttr(attrs, 'end'));
        const text = normalizeTtmlText(body);
        if (start !== undefined && text) {
            cues.push({ start, text });
            if (end !== undefined) {
                lastEndMs = end;
            }
        }
    }

    return { cues, lastEndMs };
}

export function lyricsFromTtml(ttml: string): { plainLyrics: string | null; syncedLyrics: string | null } {
    if (!ttml || !ttml.trim()) {
        return { plainLyrics: null, syncedLyrics: null };
    }

    const plainLines: string[] = [];
    const syncedLines: string[] = [];
    const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let match: RegExpExecArray | null;

    while ((match = pRegex.exec(ttml)) !== null) {
        const attrs = match[1];
        const inner = match[2];
        const lineText = normalizeTtmlText(inner);
        if (!lineText) continue;

        plainLines.push(lineText);

        const beginMs = parseTtmlTimestampMs(parseXmlAttr(attrs, 'begin'));
        if (beginMs === undefined) continue;

        const endMs = parseTtmlTimestampMs(parseXmlAttr(attrs, 'end'));
        const { cues, lastEndMs } = extractLeafTimedSpans(inner);
        syncedLines.push(buildEnhancedLrcLine(
            beginMs,
            lineText,
            cues.length > 0 ? cues : undefined,
            endMs ?? lastEndMs,
        ));
    }

    return {
        plainLyrics: plainLines.length > 0 ? plainLines.join('\n') : null,
        syncedLyrics: syncedLines.length > 0 ? syncedLines.join('\n') : null,
    };
}

async function fetchLyricsFromCider(song: Song | any) {
    const songID = song.songID || song.id;
    if (spotifyPresenter.getActiveSource() !== 'cider' || songID === '0') {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    if ((await storage.getItem('cider_use_server_lyrics')) === 'false') {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    const payload = await ciderModel.fetchServerLyricsPayload(songID);
    if (!payload) {
        return { plainLyrics: null, syncedLyrics: null, source: '' as const };
    }

    if (payload.ttml) {
        const parsed = lyricsFromTtml(payload.ttml);
        if (parsed.syncedLyrics || parsed.plainLyrics) {
            return { ...parsed, source: 'Cider' as const };
        }
    }

    if (payload.syncedLyrics) {
        return {
            plainLyrics: payload.plainLyrics ?? null,
            syncedLyrics: payload.syncedLyrics,
            source: 'Cider' as const,
        };
    }

    if (Array.isArray(payload.lines) && payload.lines.length > 0) {
        const plainLyrics = payload.lines.map(line => stripHtml(line.text ?? '')).filter(Boolean).join('\n');
        const syncedLines = payload.lines
            .filter(line => typeof (line.startTime ?? line.time) === 'number')
            .map(line => {
                const rawTime = (line.startTime ?? line.time)!;
                // Heuristic: Cider JSON line timestamps under 10000 are typically seconds if fractional, else ms if large
                const timeMs = rawTime > 1000 ? rawTime : rawTime * 1000;
                return buildEnhancedLrcLine(timeMs, line.text ?? '', undefined);
            });
        return {
            plainLyrics: plainLyrics || null,
            syncedLyrics: syncedLines.length > 0 ? syncedLines.join('\n') : null,
            source: 'Cider' as const,
        };
    }

    if (payload.plainLyrics || payload.text) {
        return {
            plainLyrics: payload.plainLyrics ?? payload.text ?? null,
            syncedLyrics: null,
            source: 'Cider' as const,
        };
    }

    return { plainLyrics: null, syncedLyrics: null, source: '' as const };
}

async function fetchLyrics(song: Song | any) {
    const title = song.title.trim().toLowerCase();
    const artist = song.artist.trim().toLowerCase();
    const songID = song.songID || song.id;
    const album = song.album || "";
    const durationSeconds = song.durationSeconds || 0;

    if (
        songID === '0' ||
        title === '' ||
        title === 'no song found' ||
        artist.includes('please log in via')
    ) {
        return {
            plainLyrics: null,
            syncedLyrics: null,
            source: '' as const,
        };
    }

    let serverLyrics:
        | { plainLyrics: string | null; syncedLyrics: string | null; source?: 'local server' | 'Jellyfin' | 'Plex' | 'Cider' | '' }
        | undefined;
    try {
        const activeSource = spotifyPresenter.getActiveSource();
        if (activeSource === 'navidrome') {
            serverLyrics = await fetchLyricsFromNavidrome(song);
        } else if (activeSource === 'jellyfin') {
            serverLyrics = await fetchLyricsFromJellyfin(song);
        } else if (activeSource === 'plex') {
            serverLyrics = await fetchLyricsFromPlex(song);
        } else if (activeSource === 'cider') {
            serverLyrics = await fetchLyricsFromCider(song);
        }

        if (serverLyrics?.syncedLyrics) {
            console.log(`Lyrics fetched from ${serverLyrics.source || activeSource} for ${song.title}`);
            return serverLyrics;
        }
    } catch (e) {
        console.error('Failed to fetch server lyrics:', e);
    }

    const url = new URL('https://api.lrcmux.dev/get');
    url.searchParams.set('title', song.title);
    url.searchParams.set('artist', song.artist);
    url.searchParams.set('level', 'word');
    url.searchParams.set('format', 'json');
    if (album && album !== 'None') {
        url.searchParams.set('album', album);
    }
    if (durationSeconds > 0) {
        url.searchParams.set('duration', Math.round(durationSeconds).toString());
    }

    try {
        const response = await fetch(url.toString());

        if (!response.ok) {
            console.log(`Lyrics not found on Lrcmux for ${song.title} (${response.status})`);
            if (serverLyrics?.plainLyrics) {
                return serverLyrics;
            }
            return {
                plainLyrics: null,
                syncedLyrics: null,
                source: '' as const,
            };
        }

        const data = (await response.json()) as LrcmuxResponse;
        const lyrics = lyricsFromLrcmux(data);
        console.log(`Lyrics fetched from Lrcmux for ${song.title}:`, data.meta?.level ?? 'none');

        if (!lyrics.syncedLyrics && serverLyrics?.plainLyrics) {
            return serverLyrics;
        }

        return {
            ...lyrics,
            source: 'Lrcmux' as const,
        };
    } catch (e) {
        console.error('Failed to fetch lyrics from Lrcmux:', e);
        if (serverLyrics?.plainLyrics) {
            return serverLyrics;
        }
        return {
            plainLyrics: null,
            syncedLyrics: null,
            source: '' as const,
        };
    }
}

export { fetchLyrics };