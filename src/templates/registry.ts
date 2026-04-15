import { PromptTemplate } from './types';
import { ImplementationTemplate } from '../prompts/implementation';
import { ReviewTemplate } from '../prompts/review';
import { ResearchTemplate } from '../prompts/research';

const registry = new Map<string, PromptTemplate>();

registry.set(ImplementationTemplate.id, ImplementationTemplate);
registry.set(ReviewTemplate.id, ReviewTemplate);
registry.set(ResearchTemplate.id, ResearchTemplate);

export function getTemplate(id: string): PromptTemplate {
    return registry.get(id) || ImplementationTemplate;
}

export function listTemplates(): PromptTemplate[] {
    return Array.from(registry.values());
}

