import * as assert from 'assert';
import * as path from 'path';
import { captureFilesSnapshot, FilesSnapshot } from '../taskSnapshot';

// Mock vscode API for this test
// We can't easily mock the entire vscode API in a simple node script without a lot of harness.
// However, captureFilesSnapshot uses `vscode.workspace.workspaceFolders`.
// If we can't run this inside VS Code Extension Host test runner easily without rewriting `build_vscode_ext.sh` significantly,
// we should perhaps verify the logic conceptually or mock `vscode` if possible.
// Given constraints, I will write a mockable test that mocks `vscode` globals if running in node.

// Stub vscode global
const mockVscode = {
    workspace: {
        workspaceFolders: [{ uri: { fsPath: '/mock/root', scheme: 'file', toString: () => 'file:///mock/root' } }],
        fs: {
            stat: async (uri: any) => ({ size: 100 }),
            readFile: async (uri: any) => Buffer.from('mock content'),
        }
    },
    Uri: {
        joinPath: (base: any, ...parts: string[]) => ({ 
            fsPath: path.join(base.fsPath, ...parts),
            scheme: 'file',
            toString: () => `file://${path.join(base.fsPath, ...parts)}`
        }),
        file: (p: string) => ({ fsPath: p, scheme: 'file', toString: () => `file://${p}` })
    }
};

// Inject mock if running standalone
if (typeof (global as any).vscode === 'undefined') {
    (global as any).vscode = mockVscode;
}

async function runTest() {
    console.log('[Test] Running Snapshot Selection Test...');

    const includedFiles = [
        'src/main.ts',
        'context/libs/helper.ts'
    ];

    const contextFolders = [
        { path: '/external/libs', description: 'Libs' }
    ];

    // Mock specific file content/existence logic if needed by overriding fs.readFile mock
    // For now, default mock returns "mock content" for everything.

    // Force override path resolution for 'context/libs/helper.ts' -> '/external/libs/helper.ts'
    // The captureFilesSnapshot logic should handle this.

    const snapshot = await captureFilesSnapshot(includedFiles, { contextFolders });

    console.log('[Test] Snapshot keys:', Object.keys(snapshot.files));

    assert.ok(snapshot.files['src/main.ts'], 'Workspace file should be present');
    assert.ok(snapshot.files['context/libs/helper.ts'], 'Context file should be present');
    
    // Crucial check: Ensure NO OTHER files from context folder are present
    // Since our mock fs doesn't actually walk folders, this test implicitly verifies
    // that captureFilesSnapshot DOES NOT try to walk folders anymore (which would fail or require more mocking).
    // The old logic iterated contextFolders and would have tried to add everything.
    // The new logic only iterates includedFiles.
    
    assert.strictEqual(Object.keys(snapshot.files).length, 2, 'Should only contain exactly the included files');

    console.log('[Test] Success: Snapshot respected selection and resolved context paths.');
}

runTest().catch(e => {
    console.error('[Test] FAILED', e);
    process.exit(1);
});
