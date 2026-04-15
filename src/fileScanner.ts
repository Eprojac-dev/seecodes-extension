import * as path from 'path';
import * as fs from 'fs/promises';
import { constants as fsConstants } from 'fs';
import ignore, { Ignore } from 'ignore';

export const EXCLUDED_DIRS = new Set<string>([
  'project',
  '.git',
  'out',
  '.pnpm-store',
  '.next',
  'dist',
  'Library',
  'node_modules',
  '.pytest_cache',
  'venv',
  'env',
  '.env',
  '.venv',
  '__pycache__',
  'target',
  'bin',
  'obj',
  '.idea',
  '.vscode',
  'vendor',
  'build',
  'coverage',
  '.gradle',
  'gradle',
  '.DS_Store',
  'Thumbs.db',
  '.mypy_cache',
  '.scannerwork',
  '.sonar',
  'artifacts'
]);

async function fileExists(filePath: string): Promise<boolean> {
    try {
        await fs.access(filePath, fsConstants.F_OK);
        return true;
    } catch {
        return false;
    }
}

export class WorkspaceIgnore {
    private ig: Ignore;
    private root: string;

    constructor(root: string) {
        this.root = root;
        this.ig = ignore();
    }

    async init() {
        this.ig = ignore();
        let hasGitignore = false;

        const gitignorePath = path.join(this.root, '.gitignore');
        if (await fileExists(gitignorePath)) {
            try {
                const content = await fs.readFile(gitignorePath, 'utf-8');
                this.ig.add(content);
                hasGitignore = true;
            } catch {}
        }
        
        const dockerignorePath = path.join(this.root, '.dockerignore');
        if (await fileExists(dockerignorePath)) {
            try {
                const content = await fs.readFile(dockerignorePath, 'utf-8');
                this.ig.add(content);
            } catch {}
        }

        if (!hasGitignore) {
            this.ig.add([
                'node_modules/', '.git/', 'out/', 'dist/', 'build/', 
                'venv/', 'env/', '.venv/', '.env', '__pycache__/', 
                '.idea/', '.vscode/', 'target/', 'bin/', 'obj/', 'coverage/',
                '.pytest_cache/', '.pnpm-store/', 'vendor/', '.gradle/',
                '.scannerwork/', '.sonar/', 'artifacts/', '.mypy_cache/'
            ]);
        }
    }

    ignores(relPath: string): boolean {
        try {
            return this.ig.ignores(relPath);
        } catch {
            return false;
        }
    }
}

export async function scanWorkspaceFiles(root: string, maxFiles: number = 15000): Promise<{ files: string[], gitIgnored: string[] }> {
  try {
    const files: string[] = [];
    const workspaceIgnore = new WorkspaceIgnore(root);
    await workspaceIgnore.init();

    const walk = async (dir: string) => {
      if (files.length >= maxFiles) return;
      let list: import('fs').Dirent[];
      try {
        list = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of list) {
        if (files.length >= maxFiles) break;

        const full = path.join(dir, entry.name);

        if (entry.isDirectory()) {
            if (EXCLUDED_DIRS.has(entry.name)) continue;
            // .git is usually excluded by EXCLUDED_DIRS, but double check
            if (entry.name === '.git' || entry.name === '.DS_Store') continue;
            
            await walk(full);
        } else if (entry.isFile()) {
            // Check exclusion for specific file names if needed
            if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
            
            const rel = path.relative(root, full).replace(/\\/g, '/');
            files.push(rel);
        }
      }
    };

    await walk(root);

    // Filter using ignore rules
    const included: string[] = [];
    const ignored: string[] = [];

    for (const f of files) {
        if (workspaceIgnore.ignores(f)) {
            ignored.push(f);
        } else {
            included.push(f);
        }
    }

    return { files: included.sort(), gitIgnored: ignored };
  } catch (e) {
    console.error('Failed to scan files', e);
    return { files: [], gitIgnored: [] };
  }
}

export async function scanContextFiles(folders: { path: string }[]): Promise<string[]> {
    const results: string[] = [];
    for (const f of folders) {
        if (!f.path || !(await fileExists(f.path))) continue;
        const folderName = path.basename(f.path);
        // Reuse scan logic (respects gitignore inside that folder)
        const { files } = await scanWorkspaceFiles(f.path);
        for (const file of files) {
            // Map to virtual path: context/<folderName>/<relPath>
            results.push(`context/${folderName}/${file}`);
        }
    }
    return results.sort();
}
