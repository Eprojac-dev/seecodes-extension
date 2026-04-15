import * as vscode from 'vscode';
import { TaiDocument, serializeTaiDocument } from './document';

export async function updateTaiDocument(document: vscode.TextDocument, docData: TaiDocument): Promise<boolean> {
    const json = serializeTaiDocument(docData);
    if (document.getText() === json) return false;

    const edit = new vscode.WorkspaceEdit();
    edit.replace(
        document.uri,
        new vscode.Range(0, 0, document.lineCount, 0),
        json
    );

    return await vscode.workspace.applyEdit(edit);
}
