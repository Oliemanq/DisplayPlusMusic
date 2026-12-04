import Song from './songModel';
import spotifyPresenter from '../presenter/spotifyPresenter';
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

/**
 * Builds a single LRC line, embedding per-word/syllable timing tags (the "enhanced" or
 * ".elrc" convention: `[00:12.00]<00:12.00>word <00:12.50>word2`) when cue-level timing
 * is available from the source data.
 *
 * When `end` is provided, a trailing timestamp tag with no following text is appended
 * (e.g. `...<00:15.00>word2<00:15.60>`). This is the standard enhanced-LRC convention for
 * marking when the last word/syllable in the line finishes, which downstream consumers
 * use to detect instrumental gaps between word-timed lines.
 */
function buildEnhancedLrcLine(start: number, value: string, cues: NavidromeCue[] | undefined, end?: number): string {
    const lineTag = formatLrcTimestamp(start, '[]');
    const strippedValue = stripHtml(value);
    if (!cues || cues.length === 0) {
        return `${lineTag}${strippedValue}`;
    }

    const wordTags = cues
        .filter(cue => typeof cue.start === 'number')
        .map(cue => `${formatLrcTimestamp(cue.start!, '<>')}${stripHtml(cue.value ?? '')}`)
        .join('');

    const endTag = typeof end === 'number' ? formatLrcTimestamp(end, '<>') : '';

    return `${lineTag}${wordTags || strippedValue}${endTag}`;
}

function mergeLrcmuxSeparators(words: LrcmuxWord[]): LrcmuxWord[] {
    const mergedWords: LrcmuxWord[] = [];
    let leadingText = '';

    for (const word of words) {
        const text = word.text ?? '';
        const trimmedText = text.trim();
        if (!trimmedText || /^\p{P}+$/u.test(trimmedText)) {
            if (mergedWords.length > 0) {
                const previousWord = mergedWords[mergedWords.length - 1];
                previousWord.text = `${previousWord.text ?? ''}${text}`;
            } else {
                leadingText += text;
            }
            continue;
        }

        mergedWords.push({ ...word, text: `${leadingText}${text}` });
        leadingText = '';
    }

    if (leadingText && mergedWords.length > 0) {
        const lastWord = mergedWords[mergedWords.length - 1];
        lastWord.text = `${lastWord.text ?? ''}${leadingText}`;
    }
    return mergedWords;
}

function alignLrcmuxWordsWithLineText(lineText: string, words: LrcmuxWord[]): string[] {
    const originalWordTexts = words.map(word => word.text ?? '');
    if (!lineText || words.length === 0) return originalWordTexts;

    const alignedWordTexts = words.map(() => '');
    let cursor = 0;
    for (let i = 0; i < words.length; i++) {
        const token = originalWordTexts[i].trim();
        if (!token) continue;

        const start = lineText.indexOf(token, cursor);
        if (start < 0) return originalWordTexts;
        const end = start + token.length;

        alignedWordTexts[i] = lineText.slice(start, end);
        if (i === 0) {
            alignedWordTexts[i] = lineText.slice(0, end);
        } else {
            alignedWordTexts[i - 1] += lineText.slice(cursor, start);
        }
        cursor = end;
    }

    if (alignedWordTexts.length > 0) {
        alignedWordTexts[alignedWordTexts.length - 1] += lineText.slice(cursor);
    }
    return alignedWordTexts;
}

function lyricsFromLrcmux(data: LrcmuxResponse) {
    const lines = data.lines ?? [];
    const plainLyrics = lines.map(line => line.text ?? '').join('\n');
    const syncedLines = lines
        .filter(line => typeof line.start === 'number')
        .map(line => {
            const lineTag = formatLrcTimestamp(line.start!, '[]');
            const words = mergeLrcmuxSeparators(
                (line.words ?? []).filter(word => typeof word.start === 'number'),
            );

            if (words.length > 0) {
                const wordTexts = alignLrcmuxWordsWithLineText(line.text ?? '', words);
                const wordTags = words
                    .map((word, index) => `${formatLrcTimestamp(word.start!, '<>')}${wordTexts[index]}`)
                    .join('');
                const endTag = typeof line.end === 'number' ? formatLrcTimestamp(line.end, '<>') : '';
                return `${lineTag}${wordTags}${endTag}`;
            }

            return `${lineTag}${line.text ?? ''}`;
        });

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
    const plainLyrics = lines.map(line => line.value ?? '').join('\n');

    // Prefer cueLine (word/syllable-level timing) when present — it carries the same
    // line text plus nested `cue` arrays for word-by-word timestamps.
    const syncedLyrics = cueLines && cueLines.length > 0
        ? cueLines
            .filter(cueLine => typeof cueLine.start === 'number')
            .map(cueLine => buildEnhancedLrcLine(cueLine.start!, cueLine.value ?? '', cueLine.cue, cueLine.end))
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

    let navidromeLyrics: Awaited<ReturnType<typeof fetchLyricsFromNavidrome>> | undefined;
    try {
        navidromeLyrics = await fetchLyricsFromNavidrome(song);
        if (navidromeLyrics.syncedLyrics) {
            console.log(`Lyrics fetched from Navidrome for ${song.title}`);
            return navidromeLyrics;
        }
    } catch (e) {
        console.error('Failed to fetch lyrics from Navidrome:', e);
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
            if (navidromeLyrics?.plainLyrics) {
                return navidromeLyrics;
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

        if (!lyrics.syncedLyrics && navidromeLyrics?.plainLyrics) {
            return navidromeLyrics;
        }

        return {
            ...lyrics,
            source: 'Lrcmux' as const,
        };
    } catch (e) {
        console.error('Failed to fetch lyrics from Lrcmux:', e);
        if (navidromeLyrics?.plainLyrics) {
            return navidromeLyrics;
        }
        return {
            plainLyrics: null,
            syncedLyrics: null,
            source: '' as const,
        };
    }
}

export { fetchLyrics };