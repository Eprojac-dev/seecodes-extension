export const INDEXING_PROMPT = 
    "You are building a repository knowledge base for an automated engineering agent.\n" +
    "This pass is GENERIC (task-agnostic). Do NOT try to optimize for any specific task.\n\n" +
    "Make sure that you clearly highlight cases that are entry points so that without reading complete files one can understand what is connected to what and where logic flows start/end.\n\n" +
    "For EACH file, return an object with:\n" +
    "- short: 1–2 sentence generic summary.\n" +
    "- detailed: a longer generic explainer: what it does; key functions/classes; inputs/outputs; dependencies; where it is used.\n" +
    "- important_symbols: list of especially important types/functions/members/constants/config keys found in this file.\n" +
    "- dependencies: list of explicit file paths or modules this file imports/requires.\n" +
    "- exports: list of symbols this file explicitly exports for use by other files.\n\n" +
    "Important symbols guidance by file type (include what applies):\n" +
    "- Go/Python: exported/public APIs plus key internal entrypoints.\n" +
    "- Dockerfile: base image(s), stages, ARG/ENV keys, exposed ports, COPY/ADD sources, ENTRYPOINT/CMD, workdir.\n" +
    "- docker-compose/compose YAML: service names, images/build context, ports, volumes, networks, depends_on, healthchecks,\n" +
    "  key env vars, key config keys.\n" +
    "- Gradle (\"Griddle\") build files (build.gradle/build.gradle.kts/settings.gradle): plugins, tasks, dependency coordinates,\n" +
    "  group/name/version, subprojects/modules, repos, key properties.\n" +
    "- SQL: schema objects (tables/views/indexes), migrations, stored procedures/functions, key queries, parameters.\n" +
    "- GraphQL (.graphql/.gql): type definitions, Query/Mutation/Subscription fields, inputs/enums, directives,\n" +
    "  and (if present) resolver names/paths.\n" +
    "- C/C++: namespaces, key classes/structs, public headers, major functions, macros, templates, build flags/includes.\n" +
    "- CUDA: kernels (__global__), device functions, launch configs, memory/layout constants, key structs.\n" +
    "- Qt (C++/QML): QObject-derived classes, signals/slots, Q_PROPERTY keys, QML components, UI entrypoints.\n" +
    "- Rust: pub structs/enums/traits, modules, feature flags, macros, crate entrypoints (main/lib), notable deps.\n" +
    "- Java: package, public classes/interfaces, key methods, annotations (e.g. DI/web), main/bootstraps.\n" +
    "- C#: namespaces, public classes/interfaces, key methods, attributes, DI registrations, endpoints/controllers.\n" +
    "- JS/TS/JSX/TSX: exported functions/classes/components, hooks, types/interfaces, constants, routes, config keys.\n" +
    "- JSON: top-level keys, schemas/versions, config knobs, environment/feature flags.\n" +
    "- PHP: classes/functions, routes/controllers, template entrypoints, config keys.\n" +
    "- HTML: page purpose, forms/inputs, ids/classes used by scripts/CSS, linked assets, embedded scripts.\n\n" +
    "IMPORTANT: The JSON keys MUST exactly match the file paths provided in the input headers.\n" +
    "Return STRICT JSON only: {\"relative/path\": {\"short\":..., \"detailed\":..., \"important_symbols\": [], \"dependencies\": [], \"exports\": []}}.\n";

export function buildDependencyAnalyzerPrompt(
    userRequest: string, 
    taskContext: string, 
    explainers: string,
    minFiles: number = 15,
    maxFiles: number = 50
): string {
    return `# TASK
You are a Senior Dependency Analyzer.
Your goal is to identify the set of files to satisfy the user request, given the repository map and JIRA task context. 
Keep only selected files count in provided files limit (up to ${maxFiles}) trying to get as much relevant files as possible so implementer AI would be able to work on them later having complete project picture.

## TASK WE WANT TO SOLVE
User Request: "${userRequest.replace(/"/g, '\\"')}"

## Instructions
- Analyze the user request and JIRA task.
- Look through the file summaries to find relevant files.
- Return a JSON list of file paths (relative to root) that are critical for this task.
- Do NOT include files that don't exist or are irrelevant.
- You MUST return at least ${minFiles} files paths if relevant.
- Return between ${minFiles} and ${maxFiles} files (inclusive).
- Output strictly a JSON array of strings. Example: ["src/main.ts", "context/lib/utils.py"]

## CONTEXT
JIRA Task Context:
${taskContext}

## Files
Explainers (File Summaries):
${explainers}
`;
}
