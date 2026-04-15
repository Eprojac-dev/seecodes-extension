import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { scanWorkspaceFiles } from '../fileScanner';
import { logInfo, logError } from '../log';
import { GraphResult, TypeEntry, FunctionEntry, VariableEntry, Location, Snippet, Usage } from './types';

// Safety limits to prevent OOM / string length errors
const MAX_TOTAL_SYMBOLS = 50000;
const MAX_SNIPPET_LENGTH = 1000;
const MAX_DEPTH = 10;
const MAX_REFS_PER_SYMBOL = 20;

// Map VS Code SymbolKind to our graph kinds
function mapSymbolKind(kind: vscode.SymbolKind): string | null {
    switch (kind) {
        case vscode.SymbolKind.Class:
        case vscode.SymbolKind.Interface:
        case vscode.SymbolKind.Struct:
        case vscode.SymbolKind.Enum:
            return 'Type';
        case vscode.SymbolKind.Function:
        case vscode.SymbolKind.Method:
        case vscode.SymbolKind.Constructor:
            return 'Function';
        case vscode.SymbolKind.Variable:
        case vscode.SymbolKind.Constant:
        case vscode.SymbolKind.Field:
        case vscode.SymbolKind.Property:
            return 'Variable';
        default:
            return null;
    }
}

function getLanguage(fileName: string): string {
    const ext = path.extname(fileName).toLowerCase();
    switch (ext) {
        case '.ts': case '.tsx': return 'typescript';
        case '.js': case '.jsx': return 'javascript';
        case '.py': return 'python';
        case '.java': return 'java';
        case '.cs': return 'csharp';
        case '.cpp': case '.c': case '.h': return 'cpp';
        case '.go': return 'go';
        case '.rs': return 'rust';
        default: return 'plaintext';
    }
}

async function getDocSymbols(uri: vscode.Uri): Promise<vscode.DocumentSymbol[]> {
    try {
        const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', uri);
        return symbols || [];
    } catch (e) {
        return [];
    }
}

async function getReferences(uri: vscode.Uri, position: vscode.Position): Promise<vscode.Location[]> {
    try {
        const refs = await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeReferenceProvider', uri, position);
        return refs || [];
    } catch (e) {
        return [];
    }
}

// Helper to flatten hierarchical document symbols with depth check
function flattenSymbols(symbols: vscode.DocumentSymbol[], uri: vscode.Uri, depth: number = 0): Array<{ symbol: vscode.DocumentSymbol; uri: vscode.Uri }> {
    if (depth > MAX_DEPTH) return [];
    const flat: Array<{ symbol: vscode.DocumentSymbol; uri: vscode.Uri }> = [];
    for (const sym of symbols) {
        flat.push({ symbol: sym, uri });
        if (sym.children) {
            flat.push(...flattenSymbols(sym.children, uri, depth + 1));
        }
    }
    return flat;
}

function rangeToLocation(uri: vscode.Uri, range: vscode.Range): Location {
    return {
        file: vscode.workspace.asRelativePath(uri),
        start_line: range.start.line + 1,
        end_line: range.end.line + 1
    };
}

async function readSnippet(uri: vscode.Uri, range: vscode.Range): Promise<string> {
    try {
        const doc = await vscode.workspace.openTextDocument(uri);
        return doc.getText(range);
    } catch {
        return "";
    }
}

export class CodeGraphGenerator {
    private types: TypeEntry[] = [];
    private functions: FunctionEntry[] = [];
    private variables: VariableEntry[] = [];
    private errors: Record<string, string> = {};
    private analyzedFiles: string[] = [];

    constructor(private readonly root: string) {}

    public async generate(): Promise<GraphResult> {
        logInfo("Starting code graph generation...");
        
        const { files } = await scanWorkspaceFiles(this.root);
        this.analyzedFiles = files;
        
        let processed = 0;
        const total = files.length;
        let totalSymbols = 0;

        // We process files sequentially to avoid overloading the extension host / LS
        for (const relPath of files) {
            // Safety check to prevent huge JSON strings crashing the extension
            if (totalSymbols >= MAX_TOTAL_SYMBOLS) {
                const msg = `[Graph] Hit safety limit of ${MAX_TOTAL_SYMBOLS} symbols. Stopping scan early to prevent OOM/Crash.`;
                logInfo(msg);
                this.errors["_GENERAL_"] = msg;
                break;
            }

            processed++;
            // Enhanced logging per file to track progress details
            logInfo(`[Graph] (${processed}/${total}) Analyzing: ${relPath}`);

            const absPath = path.join(this.root, relPath);
            const uri = vscode.Uri.file(absPath);

            try {
                // Ensure document is open/known to VS Code
                // Timeout promise to avoid hanging forever on problematic files
                await Promise.race([
                    vscode.workspace.openTextDocument(uri),
                    new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout opening doc")), 5000))
                ]);
                
                const symbols = await getDocSymbols(uri);
                const flat = flattenSymbols(symbols, uri);
                const lang = getLanguage(relPath);

                totalSymbols += flat.length;

                for (const entry of flat) {
                    const sym = entry.symbol;
                    const kind = mapSymbolKind(sym.kind);
                    if (!kind) continue;

                    const loc = rangeToLocation(uri, sym.range);
                    // Use a shorter range for definition code snippet to avoid huge strings
                    const snippetRange = new vscode.Range(sym.range.start, sym.range.end.line > sym.range.start.line + 5 ? new vscode.Position(sym.range.start.line + 5, 0) : sym.range.end);
                    const rawCode = await readSnippet(uri, snippetRange);
                    const code = rawCode.length > MAX_SNIPPET_LENGTH ? rawCode.slice(0, MAX_SNIPPET_LENGTH) + "..." : rawCode;
                    
                    const fullSnippet: Snippet = { location: loc, code };

                    if (kind === 'Type') {
                        const refs = await this.resolveReferences(uri, sym.selectionRange.start);
                        
                        this.types.push({
                            language: lang,
                            name: sym.name,
                            kind: vscode.SymbolKind[sym.kind],
                            definition: fullSnippet,
                            members: sym.children.map(c => c.name),
                            references: refs
                        });
                    } else if (kind === 'Function') {
                        const refs = await this.resolveReferences(uri, sym.selectionRange.start);
                        
                        // "Callers" are the refs found. 
                        this.functions.push({
                            language: lang,
                            name: sym.name,
                            kind: vscode.SymbolKind[sym.kind],
                            signature: sym.detail || sym.name,
                            scope: fullSnippet,
                            callers: refs,
                            called: [] 
                        });
                    } else if (kind === 'Variable') {
                        const refs = await this.resolveReferences(uri, sym.selectionRange.start);
                        this.variables.push({
                            language: lang,
                            name: sym.name,
                            type: sym.detail,
                            init: fullSnippet,
                            reads: refs,
                            writes: [] 
                        });
                    }
                }

            } catch (e: any) {
                this.errors[relPath] = e.message;
                logError(`[Graph] Error analyzing ${relPath}`, e);
            }
        }

        logInfo(`Graph generation complete. Analyzed ${processed}/${total} files. Found ${this.types.length} types, ${this.functions.length} functions, ${this.variables.length} variables.`);

        return {
            root: this.root,
            analyzed_files: this.analyzedFiles,
            types: this.types,
            functions: this.functions,
            variables: this.variables,
            errors: this.errors
        };
    }

    private async resolveReferences(uri: vscode.Uri, position: vscode.Position): Promise<Usage[]> {
        // Guard against expensive lookups
        try {
            const locations = await getReferences(uri, position);
            // Deduplicate and limit
            const unique = new Map<string, vscode.Location>();
            for (const loc of locations) {
                const key = `${loc.uri.toString()}:${loc.range.start.line}:${loc.range.start.character}`;
                if (!unique.has(key)) unique.set(key, loc);
            }
            
            const result: Usage[] = [];
            let count = 0;
            // Limit references per symbol to prevent explosion
            for (const loc of unique.values()) {
                if (count++ >= MAX_REFS_PER_SYMBOL) break;
                
                // Skip self-reference (definition)
                if (loc.uri.toString() === uri.toString() && loc.range.contains(position)) continue;

                const snippetRaw = await readSnippet(loc.uri, new vscode.Range(loc.range.start.line, 0, loc.range.start.line + 1, 0));
                const snippet = snippetRaw.length > 200 ? snippetRaw.slice(0, 200) + "..." : snippetRaw;
                
                result.push({
                    location: rangeToLocation(loc.uri, loc.range),
                    context: snippet.trim()
                });
            }
            return result;
        } catch {
            return [];
        }
    }
}

