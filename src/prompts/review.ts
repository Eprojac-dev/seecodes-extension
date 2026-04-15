import { PromptTemplate, TemplateContext } from '../templates/types';
import { renderCommonHeader, renderContextFolders, renderUserPrompt, renderWorkspaceFiles } from '../templates/renderer';

export const REVIEW_INSTRUCTIONS = `## Instructions (Execution Notes)
- Do NOT output a diff.
- Provide findings, risks, and suggested changes.
- rigorusly and carefully review the PR, print out correct comments with suggestions on what to do if any fix is needed. Comments format shall be
  1) file where; function where we comment; line contents we are commenting/suggesting.
  2) severity (order your comments by this)
  3) issue detected
  4) possible solution suggestion
  5) how fix would a fix help the project
- be polite and not heart anyones feelings, this will be actually posted to the PR author
\n`;

export const ReviewTemplate: PromptTemplate = {
    id: 'review',
    name: 'Code Review',
    render(ctx: TemplateContext) {
        return [
            renderCommonHeader(ctx),
            renderUserPrompt(ctx),
            REVIEW_INSTRUCTIONS,
            renderContextFolders(ctx),
            renderWorkspaceFiles(ctx)
        ].join('\n');
    }
};
