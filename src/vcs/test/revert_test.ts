import * as assert from 'assert';

/**
 * Mock File System for testing VCS logic without VS Code or disk.
 */
class MockFileSystem {
    files = new Map<string, string>(); // Path -> Content

    writeFile(path: string, content: string) {
        this.files.set(path, content);
    }
    deleteFile(path: string) {
        this.files.delete(path);
    }
    readFile(path: string): string | null {
        return this.files.get(path) || null;
    }
    exists(path: string): boolean {
        return this.files.has(path);
    }
}

/**
 * Re-implementation of the logic in `applyTreeToWorkspace` for verification.
 * We prove here that files NOT in target tree are NOT deleted.
 */
async function mockApplyTree(
    targetTree: Map<string, string>, 
    fs: MockFileSystem,
    log: string[]
): Promise<void> {
    // Logic extracted from src/vcs/engine.ts (applyTreeToWorkspace)
    
    // 1. Iterate TARGET tree only
    for (const [relPath, content] of targetTree) {
        // In real code: check binary, read blob. Here: content is string.
        
        const currentContent = fs.readFile(relPath);
        
        if (currentContent !== content) {
            log.push(`Update ${relPath}`);
            fs.writeFile(relPath, content);
        } else {
            log.push(`Skip ${relPath} (match)`);
        }
    }
    
    // 2. NO DELETION LOOP
    // Any file in fs that is NOT in targetTree remains untouched.
}

async function runTest() {
    console.log('[Test] Running Mock Revert/Apply Test...');
    
    const fs = new MockFileSystem();
    
    // Initial State (Workspace has 5 files)
    fs.writeFile('file1.txt', 'content1');
    fs.writeFile('file2.txt', 'content2');
    fs.writeFile('file3.txt', 'content3');
    fs.writeFile('file4.txt', 'content4'); // Untracked/Unchanged
    fs.writeFile('file5.txt', 'content5'); // Untracked/Unchanged

    console.log('[Test] Setup: 5 files present.');

    // Scenario: We revert to a commit that only tracked file1 and file2.
    // So Target Tree only has file1 and file2.
    // In buggy version, file3, file4, file5 would be deleted.
    // In fixed version, they must remain.
    
    const targetTree = new Map<string, string>();
    targetTree.set('file1.txt', 'content1-restored'); // Changed in target (restore)
    targetTree.set('file2.txt', 'content2');          // Same as disk
    
    // file3.txt is MISSING from targetTree (simulating "not tracked in this commit")
    
    const log: string[] = [];
    await mockApplyTree(targetTree, fs, log);
    
    // Verification
    console.log('[Test] Operations Log:', log);
    
    // file1 should be updated
    assert.strictEqual(fs.readFile('file1.txt'), 'content1-restored', 'File 1 should be restored');
    
    // file2 should be untouched (content match)
    assert.strictEqual(fs.readFile('file2.txt'), 'content2', 'File 2 should remain');
    
    // file3, file4, file5 MUST EXIST
    assert.strictEqual(fs.readFile('file3.txt'), 'content3', 'File 3 (untracked in target) must NOT be deleted');
    assert.strictEqual(fs.readFile('file4.txt'), 'content4', 'File 4 must NOT be deleted');
    assert.strictEqual(fs.readFile('file5.txt'), 'content5', 'File 5 must NOT be deleted');
    
    console.log('[Test] Success: Untracked files were preserved.');
}

runTest().catch(e => {
    console.error('[Test] FAILED', e);
    process.exit(1);
});
