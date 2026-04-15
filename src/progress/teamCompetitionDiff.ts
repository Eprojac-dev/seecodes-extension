import type { DiffFile, DiffHunk } from "../diff/types";
import { parseUnifiedDiff } from "../diff/parser";

export type TaskCompetitionDiffSummary = {
    changedFiles: string[];
    changedFilesCount: number;
    locAdded: number;
    locRemoved: number;
    locTotal: number;
    architectureChange: boolean;
    logicChange: boolean;
    specificationUiChange: boolean;
    architectureFilesCount: number;
    logicFilesCount: number;
    specificationUiFilesCount: number;
};

const MASSIVE_CHANGE_WARNING_FILE = "MASSIVE_CHANGE_WARNING.md";

const ARCHITECTURE_PATTERNS: RegExp[] = [
    /^infra\//i,
    /^template\.ya?ml$/i,
    /(^|\/)docker-compose(\.[^.]+)?\.ya?ml$/i,
    /(^|\/)dockerfile/i,
    /(^|\/)manifest\.ya?ml$/i,
    /(^|\/)package\.json$/i,
    /(^|\/)requirements[^/]*\.txt$/i,
    /(^|\/)pyproject\.toml$/i,
    /(^|\/)(schema|migrations?|routes?|router|controllers?|providers?|services?|resolvers?|api|workflows?|pipelines?)(\/|\.|$)/i,
    /(^|\/)(scripts\/ci|scripts\/ops|infra|template\.ya?ml)/i,
];

const UI_OR_SPEC_PATTERNS: RegExp[] = [
    /\.css$/i,
    /\.scss$/i,
    /\.sass$/i,
    /\.less$/i,
    /\.html$/i,
    /\.tsx$/i,
    /\.jsx$/i,
    /\.md$/i,
    /(^|\/)(components|pages|styles|theme|layout|ui|views?|docs|design|spec|story|stories)(\/|$)/i,
];

const LOGIC_CODE_RE =
    /\.(ts|tsx|js|jsx|py|go|rs|java|cs|c|cpp|h|hpp|sql|ya?ml|json|kt|swift|php|rb)$/i;

function matchesAny(relPath: string, patterns: RegExp[]): boolean {
    return patterns.some((pattern) => pattern.test(relPath));
}

function isArchitecturePath(relPath: string): boolean {
    return matchesAny(relPath, ARCHITECTURE_PATTERNS);
}

function isSpecificationUiPath(relPath: string): boolean {
    return matchesAny(relPath, UI_OR_SPEC_PATTERNS);
}

function isLogicPath(relPath: string): boolean {
    return LOGIC_CODE_RE.test(relPath);
}

function countLoc(hunks: DiffHunk[]): { added: number; removed: number } {
    let added = 0;
    let removed = 0;

    for (const hunk of hunks || []) {
        for (const line of hunk.lines || []) {
            if (!line) continue;
            if (line.startsWith("+") && !line.startsWith("+++")) {
                added += 1;
            } else if (line.startsWith("-") && !line.startsWith("---")) {
                removed += 1;
            }
        }
    }

    return { added, removed };
}

function inferMassiveChangedFiles(file: DiffFile): number {
    const text = (file.hunks || [])
        .flatMap((hunk) => hunk.lines || [])
        .join("\n");
    const match = text.match(/(\d+)\s+files changed/i);
    return match ? Number(match[1]) || 0 : 0;
}

export function analyzeTaskCompetitionDiff(diffText: string): TaskCompetitionDiffSummary {
    const model = parseUnifiedDiff(diffText || "");
    const changedFiles = new Set<string>();

    let locAdded = 0;
    let locRemoved = 0;
    let changedFilesCountHint = 0;

    let architectureFilesCount = 0;
    let logicFilesCount = 0;
    let specificationUiFilesCount = 0;

    for (const file of model.files || []) {
        const relPath = String(file.newPath || file.path || file.oldPath || "").replace(/^a\//, "").replace(/^b\//, "").trim();
        if (!relPath) continue;

        if (relPath === MASSIVE_CHANGE_WARNING_FILE) {
            const inferred = inferMassiveChangedFiles(file);
            if (inferred > 0) {
                changedFilesCountHint = Math.max(changedFilesCountHint, inferred);
                architectureFilesCount = Math.max(architectureFilesCount, 1);
                logicFilesCount = Math.max(logicFilesCount, 1);
                changedFiles.add(relPath);
            }
            continue;
        }

        const loc = countLoc(file.hunks || []);
        const hasMeaningfulDelta =
            loc.added > 0 ||
            loc.removed > 0 ||
            file.status === "added" ||
            file.status === "deleted" ||
            file.status === "renamed";

        if (!hasMeaningfulDelta) {
            continue;
        }

        changedFiles.add(relPath);
        locAdded += loc.added;
        locRemoved += loc.removed;

        if (isArchitecturePath(relPath)) {
            architectureFilesCount += 1;
        }
        if (isLogicPath(relPath)) {
            logicFilesCount += 1;
        }
        if (isSpecificationUiPath(relPath)) {
            specificationUiFilesCount += 1;
        }
    }

    const normalizedChangedFiles = Array.from(changedFiles).sort();
    const changedFilesCount = Math.max(changedFilesCountHint, normalizedChangedFiles.length);

    return {
        changedFiles: normalizedChangedFiles,
        changedFilesCount,
        locAdded,
        locRemoved,
        locTotal: locAdded + locRemoved,
        architectureChange: architectureFilesCount > 0,
        logicChange: logicFilesCount > 0,
        specificationUiChange: specificationUiFilesCount > 0,
        architectureFilesCount,
        logicFilesCount,
        specificationUiFilesCount,
    };
}
