import { FilesSnapshot } from '../taskSnapshot';
import { TaskSession } from '../session';

export interface ContextFolder {
  path: string;
  description: string;
}

export interface TemplateContext {
  session: TaskSession;
  model: string;
  userPrompt: string;
  snapshot: FilesSnapshot;
  contextFolders?: ContextFolder[];
  explainers?: string;
}

export interface PromptTemplate {
  id: string;
  name: string;
  description?: string;
  render(ctx: TemplateContext): string;
}

