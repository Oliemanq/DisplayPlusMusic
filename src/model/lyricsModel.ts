import Song from './songModel';
import spotifyPresenter from '../presenter/spotifyPresenter';
import ciderModel from './ciderModel';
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
        | { plainLyrics: string | null; syncedLyrics: string | null; source?: 'local server' | 'Cider' | '' }
        | undefined;
    try {
        const activeSource = spotifyPresenter.getActiveSource();
        if (activeSource === 'navidrome') {
            serverLyrics = await fetchLyricsFromNavidrome(song);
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