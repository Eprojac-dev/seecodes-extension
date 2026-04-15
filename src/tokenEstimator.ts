import * as fs from 'fs/promises';
import * as path from 'path';
import { getEncoding } from 'js-tiktoken';

type EncodingLike = {
    encode: (text: string) => { length: number };
    free?: () => void;
};

export type TokenEstimateResult = {
    model: string;
    provider: 'openai' | 'gemini' | 'unknown' | 'bedrock';
    limitTokens: number;

    totalTokens: number;
    overheadTokens: number;
    promptTokens: number;
    filesHeaderTokens: number;
    filesContentTokens: number;

    includedFiles: number;
    readableTextFiles: number;
    binaryFiles: number;

    sampledFiles: number;
    approx: boolean;

    overLimit: boolean;

    warnings: string[];
};

type FileTokenCacheEntry = {
    mtimeMs: number;
    size: number;
    isBinary: boolean;
    headerTokens: number;
    contentTokens: number;
    sampled: boolean;
};

export function modelTokenLimit(model: string): { provider: 'openai' | 'gemini' | 'unknown' | 'bedrock'; limitTokens: number } {
    if (model.includes('creative')) {
        return { provider: 'bedrock', limitTokens: 200_000 };
    }
    return { provider: 'bedrock', limitTokens: 75_000 };
}

const BINARY_EXTS = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.cur',
    '.bmp', '.tif', '.tiff', '.svg', '.heic', '.heif', '.avif', '.jp2',
    '.pdf', '.pyc', '.pyo', '.pyd', '.zip', '.gz', '.bz2', '.xz', '.7z', '.rar', '.tar', '.tgz',
    '.mp3', '.mp4', '.mov', '.mkv', '.wav', '.flac', '.m4a', '.ogg', '.webm',
    '.ttf', '.otf', '.woff', '.woff2', '.eot', '.jar', '.exe', '.dll', '.so', '.dylib',
    '.bin', '.dat', '.db', '.sqlite', '.sqlite3', '.wasm', '.vsix', '.psd', '.ai', '.eps', '.sketch'
]);

function looksBinaryByExt(relPath: string): boolean {
    const ext = path.extname(relPath || '').toLowerCase();
    if (!ext) return false;
    return BINARY_EXTS.has(ext);
}

async function sniffBinary(absPath: string): Promise<boolean> {
    try {
        const fh = await fs.open(absPath, 'r');
        try {
            const buf = Buffer.alloc(1024);
            const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
            const chunk = buf.subarray(0, bytesRead);
            return chunk.includes(0);
        } finally {
            await fh.close();
        }
    } catch {
        return false;
    }
}

export class TokenEstimator {
    private readonly _fileCache = new Map<string, FileTokenCacheEntry>();
    private readonly SAMPLE_BYTES = 200_000;
    private readonly MAX_READ_BYTES = 1_500_000;
    private _enc: EncodingLike | null = null;

    private getEncoding(): EncodingLike {
        if (!this._enc) {
            this._enc = getEncoding('o200k_base') as unknown as EncodingLike;
        }
        return this._enc!;
    }

    private headerTextForFile(relPath: string): string {
        return `\n\n### File: \`${relPath}\`\n`;
    }

    private async computeFileTokens(
        absPath: string,
        relPath: string
    ): Promise<{ entry: FileTokenCacheEntry; warnings: string[] }> {
        const enc = this.getEncoding();
        const warnings: string[] = [];
        const cacheKey = absPath;

        let st: any;
        try {
            st = await fs.stat(absPath);
        } catch (e) {
            const headerTokens = enc.encode(this.headerTextForFile(relPath)).length;
            return {
                entry: { mtimeMs: 0, size: 0, isBinary: false, headerTokens, contentTokens: 0, sampled: false },
                warnings: [`Missing file: ${relPath}`]
            };
        }

        const cached = this._fileCache.get(cacheKey);
        if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
            return { entry: cached, warnings };
        }

        const headerTokens = enc.encode(this.headerTextForFile(relPath)).length;
        let isBinary = looksBinaryByExt(relPath);
        if (!isBinary) {
            try { isBinary = await sniffBinary(absPath); } catch { isBinary = true; }
        }

        if (isBinary) {
            const entry: FileTokenCacheEntry = {
                mtimeMs: st.mtimeMs, size: st.size, isBinary: true,
                headerTokens, contentTokens: 0, sampled: false
            };
            this._fileCache.set(cacheKey, entry);
            return { entry, warnings };
        }

        let sampled = false;
        let contentTokens = 0;
        const size: number = st.size || 0;

        try {
            if (size <= this.MAX_READ_BYTES) {
                const buf = await fs.readFile(absPath);
                contentTokens = enc.encode(buf.toString('utf-8')).length;
            } else {
                sampled = true;
                const fh = await fs.open(absPath, 'r');
                try {
                    const buf = Buffer.alloc(this.SAMPLE_BYTES);
                    await fh.read(buf, 0, buf.length, 0);
                    const sampleTokens = enc.encode(buf.toString('utf-8')).length;
                    contentTokens = Math.round(sampleTokens * (size / this.SAMPLE_BYTES));
                } finally {
                    await fh.close();
                }
                warnings.push(`Sampled large file: ${relPath}`);
            }
        } catch (e) {
            warnings.push(`Read error: ${relPath}`);
        }

        const entry: FileTokenCacheEntry = {
            mtimeMs: st.mtimeMs, size, isBinary: false,
            headerTokens, contentTokens, sampled
        };
        this._fileCache.set(cacheKey, entry);
        return { entry, warnings };
    }

    async estimate(params: {
        rootPath: string;
        includedFiles: string[];
        contextFolders?: { path: string; description: string }[];
        prompt: string;
        template?: string;
        model: string;
    }): Promise<TokenEstimateResult> {
        const enc = this.getEncoding();
        const { provider, limitTokens } = modelTokenLimit(params.model);
        const overheadTokens = 1000;
        const warnings: string[] = [];

        const promptText = (params.prompt || '').trim();
        const templateText = (params.template || '').trim();
        const promptFrame = `PROMPT:\n${promptText}\n${templateText ? `\nTEMPLATE:\n${templateText}\n` : ''}`;
        const promptTokens = enc.encode(promptFrame).length;

        let filesHeaderTokens = enc.encode('\n\nFILES:\n').length;
        let filesContentTokens = 0;
        let readableTextFiles = 0;
        let binaryFiles = 0;
        let sampledFiles = 0;
        let approx = false;

        for (const relPath of params.includedFiles || []) {
            let absPath = path.join(params.rootPath, relPath);

            if (relPath.startsWith('context/') && params.contextFolders) {
                const parts = relPath.split('/');
                if (parts.length >= 3) {
                    const folderName = parts[1];
                    const rest = parts.slice(2).join('/');
                    const folder = params.contextFolders.find(f => path.basename(f.path) === folderName);
                    if (folder) {
                        absPath = path.join(folder.path, rest);
                    }
                }
            }

            const { entry, warnings: w } = await this.computeFileTokens(absPath, relPath);
            warnings.push(...w);

            filesHeaderTokens += entry.headerTokens;
            filesContentTokens += entry.contentTokens;

            if (entry.isBinary) {
                binaryFiles++;
                approx = true;
            } else {
                readableTextFiles++;
            }
            if (entry.sampled) {
                sampledFiles++;
                approx = true;
            }
        }

        const totalTokens = overheadTokens + promptTokens + filesHeaderTokens + filesContentTokens;
        const overLimit = totalTokens > limitTokens;

        if (overLimit) {
            warnings.push(`Estimated tokens exceed limit (${totalTokens} > ${limitTokens}).`);
        }

        return {
            model: params.model,
            provider,
            limitTokens,
            totalTokens,
            overheadTokens,
            promptTokens,
            filesHeaderTokens,
            filesContentTokens,
            includedFiles: readableTextFiles + binaryFiles,
            readableTextFiles,
            binaryFiles,
            sampledFiles,
            approx,
            overLimit,
            warnings
        };
    }
}
