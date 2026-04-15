export interface Location {
    file: string;
    start_line: number;
    end_line: number;
}

export interface Snippet {
    location: Location;
    code: string;
}

export interface Usage {
    location: Location;
    context: string;
    symbol?: {
        name: string;
        signature: string;
    };
}

export interface TypeEntry {
    language: string;
    name: string;
    kind: string;
    definition: Snippet;
    members: string[];
    references: Usage[];
}

export interface FunctionEntry {
    language: string;
    name: string;
    kind: string;
    signature: string;
    scope: Snippet;
    callers: Usage[];
    called: Usage[];
}

export interface VariableEntry {
    language: string;
    name: string;
    type: string | null;
    init: Snippet;
    reads: Usage[];
    writes: Usage[];
}

export interface GraphResult {
    root: string;
    analyzed_files: string[];
    types: TypeEntry[];
    functions: FunctionEntry[];
    variables: VariableEntry[];
    errors: Record<string, string>;
}

