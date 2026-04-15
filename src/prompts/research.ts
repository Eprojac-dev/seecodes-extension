import { PromptTemplate, TemplateContext } from '../templates/types';
import { renderCommonHeader, renderContextFolders, renderUserPrompt, renderWorkspaceFiles, renderExplainers } from '../templates/renderer';

export const RESEARCH_PLAN_PROMPT = `Create a research document planning how best to solve current issue in high level steps providing a set of potential approaches up/down sides compared, rooted in current app context in the initial task language.`;

export const RESEARCH_INSTRUCTIONS = `## Instructions (Execution Notes)
- You are writing a research document.
- Analyze the provided task and code context.
- Create or update the file \`research.md\`.
- Output the content of \`research.md\` inside a file block.
- Keep the document structured, clear, and focused on solving the task.
- Use the provided "Explainers" to understand the broader codebase context if available.
- IMPORTANT: Return ONLY the file block. Do not include conversational text before or after.
- If changes may be applyed to only the selection user Selected us to focus on - then try to apply user task specifically to that parts of current research document while rewritting it.
Note: your response will be automatically processed so please always print out files in format:
### File: \`research.md\`
\`\`\`\`

content

\`\`\`\`
\n`;

export const ResearchTemplate: PromptTemplate = {
    id: 'research',
    name: 'Research',
    render(ctx: TemplateContext) {
        return [
            renderCommonHeader(ctx),
            renderUserPrompt(ctx),
            RESEARCH_INSTRUCTIONS,
            renderExplainers(ctx),
            renderContextFolders(ctx),
            renderWorkspaceFiles(ctx),
        ].join('\n');
    }
};

export function buildResearchAnalyzerPrompt(
    actionGuidance: string,
    selectedQuote: string,
    taskMarkdown: string,
    researchMarkdown: string,
    explainersContent: string
): string {
    const quoteLine = selectedQuote ? `Selected Quote: "${selectedQuote.replace(/"/g, '\\"')}"\n` : "";
    return `# TASK
You are a Senior Dependency Analyzer.
Your goal is to identify the minimal set of files required to satisfy the user request, given the repository map and JIRA task context.

## TASK WE WANT TO SOLVE
User Request: "${actionGuidance.replace(/"/g, '\\"')}"
${quoteLine}
## Instructions
- Analyze the user request and JIRA task.
- Look through the file summaries to find relevant files.
- Return a JSON list of file paths (relative to root) that are critical for this task.
- Do NOT include files that don't exist or are irrelevant.
- You MUST return at least 10 files paths.
- Return between 10 and 50 files (inclusive).
- Output strictly a JSON array of strings. Example: ["src/main.ts", "context/lib/utils.py"]

## CONTEXT
TASK.md:
${taskMarkdown}

RESEARCH.md:
${researchMarkdown}

## Files
Explainers:
${explainersContent}
`;
}

export function buildResearchEditPrompt(
    taskLine: string,
    actionGuidance: string,
    selectedQuote: string
): string {
    const quoteLine = selectedQuote ? `\nSelected quote to focus on:\n"${selectedQuote}"\n` : "";
    return [
        `# Task: ${taskLine}`,
        actionGuidance,
        quoteLine
    ].join("\n").trim() + "\n";
}
