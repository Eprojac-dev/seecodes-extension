import * as vscode from 'vscode';
import { ApiClient } from '../../api';
import { TaskSession } from '../../session';
import { TaiDocument, normalizeTaiDocument } from '../document';
import { logInfo, logError } from '../../log';
import { updateTaiDocument } from '../vscode-utils';

export class TaskInitController {
    public async hydrateDocumentFromBackend(
        session: TaskSession,
        document: vscode.TextDocument,
        existingDoc?: TaiDocument
    ): Promise<boolean> {
        try {
            logInfo(`Hydrating task ${session.taskId} from backend...`);
            const api = new ApiClient(session);
            const response = await api.getTaskContext();

            if (response?.ok && (response.initialTai || response.context)) {
                let newDoc: TaiDocument;

                if (response.initialTai) {
                    newDoc = normalizeTaiDocument(response.initialTai);
                } else if (response.context) {
                    const { context } = response;
                    newDoc = normalizeTaiDocument({
                        task: {
                            id: session.taskId,
                            project: session.projectId,
                            title: context.title || `Task ${session.taskId}`,
                            descriptionMd: context.descriptionMd || '',
                            attachments: [
                                ...(context.attachments || []).map(a => ({
                                    type: 'file' as const,
                                    name: a.filename,
                                    url: a.url,
                                    fileType: a.contentType
                                })),
                                ...(context.images || []).map(i => ({
                                    type: 'image' as const,
                                    name: i.filename,
                                    url: `data:${i.contentType};base64,${i.base64}`,
                                    thumbnail: `data:${i.contentType};base64,${i.base64}`,
                                    fileType: i.contentType
                                }))
                            ],
                            status: 'open',
                            priority: 'medium',
                            assignee: 'Unassigned',
                            dueDate: '',
                            labels: [],
                            contextFolders: [],
                            url: context.issueLink
                        }
                    });
                } else {
                    logError('Backend returned ok but no content');
                    return false;
                }

                if (existingDoc) {
                    const preserveResearch =
                        !!existingDoc.research.content?.trim() ||
                        existingDoc.research.messages.length > 0;

                    if (preserveResearch) {
                        newDoc.research = {
                            ...newDoc.research,
                            ...existingDoc.research,
                            settings: {
                                ...newDoc.research.settings,
                                ...existingDoc.research.settings
                            }
                        };
                    }

                    if (existingDoc.implementation.messages.length > 0) {
                        newDoc.implementation = existingDoc.implementation;
                    }

                    if (existingDoc.diff.messages.length > 0 || existingDoc.diff.reviewOutput) {
                        newDoc.diff = existingDoc.diff;
                    }

                    if (existingDoc.ui?.activeTab) {
                        newDoc.ui.activeTab = existingDoc.ui.activeTab;
                    }
                }

                newDoc.ui.isLoading = false;
                const updated = await updateTaiDocument(document, newDoc);
                if (updated) {
                    logInfo('Hydration complete (file updated).');
                } else {
                    logInfo('Hydration complete (file matches backend).');
                }
                return updated;
            } else {
                logInfo('No initial context found on backend.');
                return false;
            }
        } catch (e: any) {
            logError('Hydration failed', e);
            return false;
        }
    }
}
