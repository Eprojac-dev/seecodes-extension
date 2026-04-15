const REASONING_BLOCK_RE = /<(reasoning|think|analysis)>[\s\S]*?<\/\1>\s*/gi;
const CODE_FENCE_RE = /(`{3,4})[^\n\r]*\r?\n([\s\S]*?)\r?\n\1/gi;
const TIMESTAMP_PREFIX_RE = /^(\[[^\]]+\]\s*)([\s\S]*)$/;
const BULLET_PREFIX_RE = /^(?:[-*•·]\s+|\d+[.)]\s+|#{1,6}\s+|>\s+)/;
const LEAD_IN_RE =
    /^(?:(?:here(?:'s| is)?|below is|final(?: answer| line)?|concise(?: log)? line|single concise log line|summary|result|response|output)\s*[:\-–—]\s*)/i;
const META_ONLY_RE =
    /^(?:recent activity logs?|activity logs?|here(?:'s| is)?(?: the)?|below is|final(?: answer| line)?|concise(?: log)? line|single concise log line|summary|result|response|output|json)$/i;

function normalizeNewlines(value: string): string {
    return String(value || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function collapseWhitespace(value: string): string {
    return String(value || '').replace(/\s+/g, ' ').trim();
}

function stripLeadingLanguageLabel(value: string): string {
    const normalized = normalizeNewlines(value).trim();
    if (!normalized) return '';

    const lines = normalized.split('\n');
    if (lines.length > 1 && /^(?:json|text|txt|markdown|md)$/i.test(lines[0].trim())) {
        return lines.slice(1).join('\n').trim();
    }

    return normalized;
}

function stripSurroundingQuotes(value: string): string {
    let current = String(value || '').trim();
    let changed = true;

    while (changed && current.length >= 2) {
        changed = false;

        for (const [start, end] of [
            ['"', '"'],
            ["'", "'"],
            ['`', '`']
        ] as Array<[string, string]>) {
            if (current.startsWith(start) && current.endsWith(end)) {
                current = current.slice(1, -1).trim();
                changed = true;
                break;
            }
        }
    }

    return current;
}

function stripDecorations(value: string): string {
    let current = stripSurroundingQuotes(String(value || ''));
    current = current.replace(BULLET_PREFIX_RE, '').trim();
    current = current.replace(/^[–—-]\s+/, '').trim();
    current = current.replace(LEAD_IN_RE, '').trim();
    return stripSurroundingQuotes(current);
}

function maybeShortenVerboseCandidate(value: string): string {
    let current = collapseWhitespace(value);
    if (current.length <= 320) return current;

    const sentences =
        current
            .match(/[^.!?]+[.!?]?/g)
            ?.map((sentence) => sentence.trim())
            .filter(Boolean) || [];

    if (sentences.length > 1) {
        const lastSentence = sentences[sentences.length - 1];
        if (lastSentence.length >= 16 && lastSentence.length < current.length) {
            current = lastSentence;
        }
    }

    if (current.length > 320) {
        current = `${current.slice(0, 317).trimEnd()}…`;
    }

    return current;
}

function finalizeCandidate(value: string): string {
    const normalized = normalizeNewlines(value)
        .replace(REASONING_BLOCK_RE, '')
        .replace(CODE_FENCE_RE, (_match, _fence, inner) => `\n${inner}\n`)
        .trim();

    if (!normalized) return '';

    const stripped = stripDecorations(normalized);
    if (!stripped) return '';

    return maybeShortenVerboseCandidate(stripped);
}

function isMetaOnlyLine(value: string): boolean {
    const normalized = collapseWhitespace(stripDecorations(value));
    if (!normalized) return true;
    return META_ONLY_RE.test(normalized);
}

function extractFromJsonValue(value: unknown): string | null {
    if (typeof value === 'string') {
        const cleaned = finalizeCandidate(value);
        return cleaned || null;
    }

    if (Array.isArray(value)) {
        for (const item of value) {
            const extracted = extractFromJsonValue(item);
            if (extracted) return extracted;
        }
        return null;
    }

    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;

        for (const key of ['logLine', 'log', 'line', 'summary', 'message', 'result', 'content']) {
            if (record[key] !== undefined && record[key] !== null) {
                const extracted = extractFromJsonValue(record[key]);
                if (extracted) return extracted;
            }
        }

        for (const nested of Object.values(record)) {
            const extracted = extractFromJsonValue(nested);
            if (extracted) return extracted;
        }
    }

    return null;
}

function tryExtractJsonCandidate(value: string): string | null {
    const normalized = stripLeadingLanguageLabel(value);
    if (!normalized || !/^[\[{]/.test(normalized)) return null;

    try {
        return extractFromJsonValue(JSON.parse(normalized));
    } catch {
        return null;
    }
}

function unique(values: string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();

    for (const value of values) {
        const trimmed = value.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
    }

    return out;
}

function buildCandidates(value: string): string[] {
    const normalized = normalizeNewlines(value)
        .replace(REASONING_BLOCK_RE, '')
        .replace(CODE_FENCE_RE, (_match, _fence, inner) => `\n${inner}\n`)
        .trim();

    if (!normalized) return [];

    const candidates: string[] = [];
    const wholeJson = tryExtractJsonCandidate(normalized);
    if (wholeJson) {
        candidates.push(wholeJson);
    }

    const lines = normalized
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

    for (const line of lines) {
        const jsonCandidate = tryExtractJsonCandidate(line);
        if (jsonCandidate) {
            candidates.push(jsonCandidate);
        }

        const cleaned = finalizeCandidate(line);
        if (cleaned) {
            candidates.push(cleaned);
        }
    }

    const wholeClean = finalizeCandidate(normalized);
    if (wholeClean) {
        candidates.push(wholeClean);
    }

    return unique(candidates);
}

/**
 * Extract the single concise activity-log line from raw AI output.
 * Returns an empty string when no useful non-meta line can be recovered.
 */
export function extractRecentActivityLogLine(rawOutput: string): string {
    const candidates = buildCandidates(rawOutput);

    for (const candidate of candidates) {
        if (!isMetaOnlyLine(candidate)) {
            return candidate;
        }
    }

    return '';
}

/**
 * Clean a persisted log entry while preserving its `[timestamp] ` prefix.
 */
export function sanitizeRecentActivityLogEntry(entry: string): string {
    const normalized = normalizeNewlines(entry).trim();
    if (!normalized) return '';

    const timestampMatch = TIMESTAMP_PREFIX_RE.exec(normalized);
    if (!timestampMatch) {
        return extractRecentActivityLogLine(normalized) || finalizeCandidate(normalized) || normalized;
    }

    const prefix = timestampMatch[1];
    const body = timestampMatch[2] || '';
    const cleaned = extractRecentActivityLogLine(body) || finalizeCandidate(body);

    return cleaned ? `${prefix}${cleaned}` : normalized;
}

export function sanitizeRecentActivityLogs(entries: readonly string[]): { logs: string[]; changed: boolean } {
    const logs: string[] = [];
    let changed = false;

    for (const rawEntry of entries) {
        const original = normalizeNewlines(String(rawEntry || '')).trim();
        if (!original) {
            changed = true;
            continue;
        }

        const sanitized = sanitizeRecentActivityLogEntry(original);
        if (sanitized !== original) {
            changed = true;
        }

        if (sanitized) {
            logs.push(sanitized);
        }
    }

    return { logs, changed };
}
