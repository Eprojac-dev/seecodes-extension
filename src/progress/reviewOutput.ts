export interface TaskProgressReviewPayload {
    ready: string[];
    left: string[];
    progress: string;
    confidence: string;
    risks: string[];
}

export interface TaskProgressReviewParseResult {
    value: TaskProgressReviewPayload | null;
    recovered: boolean;
    notes: string[];
}

type Candidate = {
    label: string;
    text: string;
};

const THINK_TAG_RE = /<(reasoning|think)>[\s\S]*?<\/\1>\s*/gi;
const CODE_FENCE_RE = /(`{3,4})[^\n\r]*[\r]?\n([\s\S]*?)[\r]?\n\1/gi;
const BULLET_PREFIX_RE = /^(?:[-*•·]\s+|\d+[.)]\s+)/;

function cleanReviewOutput(rawOutput: string): string {
    return String(rawOutput || '')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(THINK_TAG_RE, '')
        .trim();
}

function stripLeadingLanguageLabel(text: string): string {
    const normalized = String(text || '').trim();
    if (!normalized) return '';
    const lines = normalized.split('\n');
    if (lines.length > 1 && /^(json|javascript|js|ts|txt|text)$/i.test(lines[0].trim())) {
        return lines.slice(1).join('\n').trim();
    }
    return normalized;
}

function pushUnique(values: string[], value: string) {
    if (!value) return;
    if (!values.includes(value)) values.push(value);
}

function splitLooseList(text: string): string[] {
    const normalized = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (!normalized) return [];

    const multiline = normalized
        .split('\n')
        .map((line) => stripBulletPrefix(line))
        .filter(Boolean);

    if (multiline.length > 1) {
        return dedupe(multiline);
    }

    const inline = normalized
        .split(/(?:\s*[•·]\s+|\s*;\s+|\s+\|\s+)/)
        .map((part) => stripBulletPrefix(part))
        .filter(Boolean);

    if (inline.length > 1) {
        return dedupe(inline);
    }

    return dedupe([stripBulletPrefix(normalized)].filter(Boolean));
}

function dedupe(items: string[]): string[] {
    const out: string[] = [];
    for (const item of items) {
        const trimmed = item.trim();
        if (!trimmed) continue;
        if (!out.includes(trimmed)) out.push(trimmed);
    }
    return out;
}

function stripBulletPrefix(line: string): string {
    return String(line || '')
        .trim()
        .replace(/^#+\s*/, '')
        .replace(BULLET_PREFIX_RE, '')
        .replace(/^>\s*/, '')
        .replace(/^["'`]+/, '')
        .replace(/["'`]+$/, '')
        .trim();
}

function normalizeHeadingLine(line: string): string {
    return stripBulletPrefix(
        String(line || '')
            .replace(/[*_`]/g, '')
            .replace(/[:：]\s*$/, '')
    ).toLowerCase();
}

function coerceScalarText(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);

    if (typeof value === 'object') {
        const record = value as Record<string, unknown>;
        for (const key of ['text', 'label', 'message', 'value', 'summary', 'title', 'item']) {
            const nested = record[key];
            if (nested === null || nested === undefined) continue;
            const text = coerceScalarText(nested);
            if (text) return text;
        }
    }

    return '';
}

function normalizeList(value: unknown): string[] {
    if (value === null || value === undefined) return [];

    if (Array.isArray(value)) {
        const out: string[] = [];
        for (const item of value) {
            const text = coerceScalarText(item);
            if (!text) continue;
            for (const piece of splitLooseList(text)) {
                pushUnique(out, piece);
            }
        }
        return out;
    }

    const text = coerceScalarText(value);
    if (!text) return [];
    return splitLooseList(text);
}

function clampPercent(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(100, Math.round(value)));
}

function normalizeProgress(value: unknown): string {
    if (typeof value === 'number' && Number.isFinite(value)) {
        const percent = value >= 0 && value <= 1 ? value * 100 : value;
        return `${clampPercent(percent)}%`;
    }

    const text = coerceScalarText(value);
    if (!text) return '0%';

    const match = text.match(/(-?\d+(?:\.\d+)?)\s*%?/);
    if (!match) return '0%';

    let numeric = Number(match[1]);
    if (!Number.isFinite(numeric)) return '0%';
    if (numeric >= 0 && numeric <= 1 && !/%/.test(text)) {
        numeric *= 100;
    }

    return `${clampPercent(numeric)}%`;
}

function normalizeConfidence(value: unknown): string {
    const text = coerceScalarText(value);
    if (!text) return 'Medium';

    const lower = text.toLowerCase();
    if (/\bhigh\b/.test(lower)) return 'High';
    if (/\bmedium\b/.test(lower) || /\bmed\b/.test(lower)) return 'Medium';
    if (/\blow\b/.test(lower)) return 'Low';

    return text.length > 32 ? text.slice(0, 32).trim() : text;
}

function tryParseStructuredReview(candidate: string): TaskProgressReviewPayload | null {
    try {
        const parsed = JSON.parse(candidate);
        return normalizeReviewObject(parsed);
    } catch {
        return null;
    }
}

function normalizeReviewObject(value: unknown, depth = 0): TaskProgressReviewPayload | null {
    if (depth > 3) return null;

    if (Array.isArray(value)) {
        if (value.length === 1) {
            return normalizeReviewObject(value[0], depth + 1);
        }
        return null;
    }

    if (!value || typeof value !== 'object') {
        return null;
    }

    const objectValue = value as Record<string, unknown>;
    const lower: Record<string, unknown> = {};

    for (const [key, entryValue] of Object.entries(objectValue)) {
        lower[key.toLowerCase()] = entryValue;
    }

    const ready = normalizeList(lower.ready ?? lower.done ?? lower.completed);
    const left = normalizeList(lower.left ?? lower.remaining ?? lower.todo ?? lower['nextsteps']);
    const risks = normalizeList(lower.risks ?? lower.blockers ?? lower['riskflags'] ?? lower.blocker);
    const progress = normalizeProgress(
        lower.progress ?? lower.progresspct ?? lower.percent ?? lower.percentage ?? lower.percentcomplete
    );
    const confidence = normalizeConfidence(lower.confidence ?? lower.certainty ?? lower.level);

    const hasSignal =
        ready.length > 0 ||
        left.length > 0 ||
        risks.length > 0 ||
        progress !== '0%' ||
        coerceScalarText(lower.confidence ?? lower.certainty ?? lower.level) !== '';

    if (!hasSignal) {
        for (const nestedKey of ['result', 'data', 'review', 'output', 'payload']) {
            const nested = lower[nestedKey];
            if (typeof nested === 'string') {
                const parsedNested = tryParseStructuredReview(nested);
                if (parsedNested) return parsedNested;
                continue;
            }

            const normalizedNested = normalizeReviewObject(nested, depth + 1);
            if (normalizedNested) return normalizedNested;
        }
        return null;
    }

    return {
        ready,
        left,
        progress,
        confidence,
        risks
    };
}

function extractCodeFenceContents(text: string): Candidate[] {
    const out: Candidate[] = [];
    let match: RegExpExecArray | null;
    let index = 0;
    CODE_FENCE_RE.lastIndex = 0;

    while ((match = CODE_FENCE_RE.exec(text)) !== null) {
        index += 1;
        const content = stripLeadingLanguageLabel(match[2] || '');
        if (!content) continue;
        out.push({
            label: `fenced block #${index}`,
            text: content
        });
    }

    return out;
}

function extractBalancedJsonObjects(text: string): Candidate[] {
    const out: Candidate[] = [];
    let start = -1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let index = 0;

    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];

        if (start === -1) {
            if (ch === '{') {
                start = i;
                depth = 1;
                inString = false;
                escaped = false;
            }
            continue;
        }

        if (inString) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (ch === '\\') {
                escaped = true;
                continue;
            }
            if (ch === '"') {
                inString = false;
            }
            continue;
        }

        if (ch === '"') {
            inString = true;
            continue;
        }

        if (ch === '{') {
            depth += 1;
            continue;
        }

        if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
                index += 1;
                out.push({
                    label: `balanced object #${index}`,
                    text: text.slice(start, i + 1).trim()
                });
                start = -1;
            }
        }
    }

    return out;
}

function sanitizeLooseJson(text: string): string {
    let sanitized = stripLeadingLanguageLabel(text).trim();
    if (!sanitized) return sanitized;

    sanitized = sanitized
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/([{,]\s*)'?(ready|left|progress|confidence|risks)'?(\s*:)/gi, '$1"$2"$3');

    return sanitized;
}

function extractProgressFromText(text: string): string {
    const direct = text.match(/\b(?:progress|readiness|completion)\b[^0-9-]{0,24}(-?\d+(?:\.\d+)?)\s*%?/i);
    if (direct?.[1]) return normalizeProgress(direct[1]);

    const fallback = text.match(/\b(-?\d+(?:\.\d+)?)\s*%\b/);
    if (fallback?.[1]) return normalizeProgress(fallback[1]);

    return '0%';
}

function extractConfidenceFromText(text: string): string {
    const explicit = text.match(/\b(?:confidence|certainty)\b[^A-Za-z]{0,12}([A-Za-z][A-Za-z -]{0,24})/i);
    if (explicit?.[1]) return normalizeConfidence(explicit[1]);

    return normalizeConfidence(text);
}

function parseSectionsFallback(text: string): TaskProgressReviewPayload | null {
    const sanitized = text.replace(CODE_FENCE_RE, (_match, _fence, content) => `\n${content}\n`);
    const lines = sanitized.split('\n');

    const buckets: Pick<TaskProgressReviewPayload, 'ready' | 'left' | 'risks'> = {
        ready: [],
        left: [],
        risks: []
    };

    let currentSection: keyof typeof buckets | null = null;
    let progress = '0%';
    let confidence = 'Medium';

    for (const rawLine of lines) {
        const line = String(rawLine || '').trim();
        if (!line) continue;
        if (line.startsWith('```')) continue;

        const heading = normalizeHeadingLine(line);

        if (
            heading === 'ready' ||
            heading === "what's ready" ||
            heading === 'whats ready' ||
            heading === 'done' ||
            heading === 'completed'
        ) {
            currentSection = 'ready';
            continue;
        }

        if (
            heading === 'left' ||
            heading === "what's left" ||
            heading === 'whats left' ||
            heading === 'remaining' ||
            heading === 'todo' ||
            heading === 'to do' ||
            heading === 'next steps'
        ) {
            currentSection = 'left';
            continue;
        }

        if (
            heading === 'risk' ||
            heading === 'risks' ||
            heading === 'risk flags' ||
            heading === 'risk flag' ||
            heading === 'blocker' ||
            heading === 'blockers'
        ) {
            currentSection = 'risks';
            continue;
        }

        const maybeProgress = extractProgressFromText(line);
        if (maybeProgress !== '0%') {
            progress = maybeProgress;
        }

        const maybeConfidence = extractConfidenceFromText(line);
        if (maybeConfidence && maybeConfidence !== 'Medium') {
            confidence = maybeConfidence;
        }

        if (currentSection) {
            const item = stripBulletPrefix(line);
            if (item) {
                pushUnique(buckets[currentSection], item);
            }
        }
    }

    const hasSignal =
        buckets.ready.length > 0 ||
        buckets.left.length > 0 ||
        buckets.risks.length > 0 ||
        progress !== '0%';

    if (!hasSignal) {
        return null;
    }

    return {
        ready: buckets.ready,
        left: buckets.left,
        progress,
        confidence,
        risks: buckets.risks
    };
}

function buildCandidates(cleaned: string): Candidate[] {
    const out: Candidate[] = [];
    const seen = new Set<string>();

    const add = (label: string, text: string) => {
        const normalized = String(text || '').trim();
        if (!normalized) return;
        if (seen.has(normalized)) return;
        seen.add(normalized);
        out.push({ label, text: normalized });
    };

    add('full output', cleaned);

    for (const candidate of extractCodeFenceContents(cleaned)) {
        add(candidate.label, candidate.text);
    }

    for (const candidate of extractBalancedJsonObjects(cleaned)) {
        add(candidate.label, candidate.text);
    }

    for (const fenced of extractCodeFenceContents(cleaned)) {
        for (const candidate of extractBalancedJsonObjects(fenced.text)) {
            add(`${fenced.label} / ${candidate.label}`, candidate.text);
        }
    }

    return out;
}

export function parseTaskProgressReviewOutput(rawOutput: string): TaskProgressReviewParseResult {
    const cleaned = cleanReviewOutput(rawOutput);
    const notes: string[] = [];

    if (!cleaned) {
        return {
            value: null,
            recovered: false,
            notes: ['AI review output was empty.']
        };
    }

    const candidates = buildCandidates(cleaned);

    for (const candidate of candidates) {
        const parsed = tryParseStructuredReview(candidate.text);
        if (!parsed) continue;

        if (candidate.label !== 'full output') {
            notes.push(`Recovered review data from ${candidate.label}.`);
        }

        return {
            value: parsed,
            recovered: candidate.label !== 'full output',
            notes
        };
    }

    for (const candidate of candidates) {
        const sanitized = sanitizeLooseJson(candidate.text);
        if (!sanitized || sanitized === candidate.text) continue;

        const parsed = tryParseStructuredReview(sanitized);
        if (!parsed) continue;

        notes.push(`Recovered review data by sanitizing ${candidate.label}.`);
        return {
            value: parsed,
            recovered: true,
            notes
        };
    }

    const fallback = parseSectionsFallback(cleaned);
    if (fallback) {
        notes.push('Recovered review data from loose markdown/text sections.');
        return {
            value: fallback,
            recovered: true,
            notes
        };
    }

    notes.push('Could not extract a valid task review JSON object from AI output.');
    return {
        value: null,
        recovered: false,
        notes
    };
}

export function buildProgressReviewRepairPrompt(rawOutput: string, taskLanguage: string): string {
    const sourceOutput = cleanReviewOutput(rawOutput).slice(0, 16_000);
    const language = String(taskLanguage || '').trim() || 'English';

    return [
        'You are repairing malformed JSON produced by a previous task-progress review.',
        '',
        'Return exactly ONE valid JSON object with this schema:',
        '{',
        '  "ready": ["item 1", "item 2"],',
        '  "left": ["item 1", "item 2"],',
        '  "progress": "45%",',
        '  "confidence": "Medium",',
        '  "risks": ["risk 1", "risk 2"]',
        '}',
        '',
        'Rules:',
        '- Output JSON only. No markdown fences. No commentary. No second object.',
        '- Use the exact English property names: ready, left, progress, confidence, risks.',
        `- Keep the list item values in ${language} when possible, but keep the JSON keys in English.`,
        '- "progress" must be a percentage string between 0% and 100%.',
        '- "confidence" must be a short string, preferably High, Medium, or Low.',
        '- If any field is missing, infer conservatively or use an empty array / "0%" / "Medium".',
        '',
        'BEGIN MALFORMED SOURCE OUTPUT',
        sourceOutput,
        'END MALFORMED SOURCE OUTPUT'
    ].join('\n');
}
