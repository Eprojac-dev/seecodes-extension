import { PromptTemplate, TemplateContext } from '../templates/types';
import { renderCommonHeader, renderContextFolders, renderUserPrompt, renderWorkspaceFiles } from '../templates/renderer';

export const EDITOR_INSTRUCTIONS = `## Instructions (Execution Notes)
Note 1: Ignore if you do not see .md files, its due to us saving tokens.
Note 2: please, if you think we do not need a file no more print it out as empty single blank line file.
Note 3: make sure to make a fix in less than 4500 lines of changed/new files, all printed out files MUST be complete, NO SKIPS!
Note 4: when you will be modifying large files (700 lines+ please split them into two around 400 lines)

HARD QUALITY REQUIREMENTS (NO EXCEPTIONS):
- Output ONLY complete implementations. NO stubs. NO incomplete functions. NO TODO-only edits.
- If you modify a file, do ALL required changes for that file in ONE pass (avoid partial edits across multiple outputs).
- Keep the repo compilable after your changes.
Note 5: your response will be automatically processed so please always print out ONLY complete files
Note 6: your response will be automatically processed so please always print out files in format:
### File: \`path/to/file\`
\`\`\`\`

file contents

\`\`\`\`

Think hard, printout only changed and new created files in copy-past-run style and a ### File: explainer.md of what you have modified why and how.
\n`;

export const ImplementationTemplate: PromptTemplate = {
    id: 'diff',
    name: 'Edit Code',
    render(ctx: TemplateContext) {
        return [
            renderCommonHeader(ctx),
            renderUserPrompt(ctx),
            EDITOR_INSTRUCTIONS,
            renderContextFolders(ctx),
            renderWorkspaceFiles(ctx)
        ].join('\n');
    }
};
