import { TemplateContext } from './types';
import * as path from 'path';

// Helper to scrub long continuous strings (base64/binary)
function scrubContent(text: string): string {
    if (!text) return '';
    // Use a regex that targets long continuous alphanumeric strings (base64-like)
    // Matches 128+ chars of alphanumeric + standard base64 symbols
    return text.replace(/[a-zA-Z0-9+/=]{128,}/g, (match) => {
        return match.slice(0, 128) + '...';
    });
}

// Helper to build tree structure from file paths
function buildTree(paths: string[]): any {
    const tree: any = {};
    for (const p of paths) {
        const parts = p.split('/');
        let current = tree;
        for (const part of parts) {
            if (!current[part]) {
                current[part] = {};
            }
            current = current[part];
        }
    }
    return tree;
}

// Recursive helper to render the tree structure visually
function renderTree(tree: any, prefix = ''): string {
    const keys = Object.keys(tree).sort((a, b) => {
        const aIsFile = Object.keys(tree[a]).length === 0;
        const bIsFile = Object.keys(tree[b]).length === 0;
        // Folders first, then files
        if (!aIsFile && bIsFile) return -1;
        if (aIsFile && !bIsFile) return 1;
        return a.localeCompare(b);
    });

    let result = '';
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const isLast = i === keys.length - 1;
        const connector = isLast ? '└── ' : '├── ';
        const childPrefix = isLast ? '    ' : '│   ';
        
        result += `${prefix}${connector}${key}\n`;
        
        const children = tree[key];
        if (Object.keys(children).length > 0) {
            result += renderTree(children, prefix + childPrefix);
        }
    }
    return result;
}

function generateTreeString(paths: string[]): string {
    if (paths.length === 0) return '';
    const tree = buildTree(paths);
    return renderTree(tree);
}

export function renderCommonHeader(ctx: TemplateContext): string {
  return `You are a full stack, certified Seniour engeneer.
`;
}

export function renderUserPrompt(ctx: TemplateContext): string {
  return `${ctx.userPrompt.trim()}` +
`

`;
}

export function renderExplainers(ctx: TemplateContext): string {
  if (!ctx.explainers) return '';
  return `## File Summaries (Explainers)
Use these summaries to understand the codebase structure and relationships.

\`\`\`json
${ctx.explainers}
\`\`\`
\n`;
}

export function renderContextFolders(ctx: TemplateContext): string {
  if (!ctx.contextFolders || ctx.contextFolders.length === 0) return '';

  const parts: string[] = [`## Additional Contexts Folders (For you to inspect and be inspired by)\n\n`];
  
  for (const folder of ctx.contextFolders) {
    const folderName = path.basename(folder.path);
    parts.push(`### Context Folder: ${folderName}\n`);
    parts.push(`Description: ${folder.description}\n\n`);
    
    // Find files belonging to this folder in snapshot
    // In captureFilesSnapshot, we map context folder files to "context/<foldername>/relpath"
    const prefix = `context/${folderName}/`;
    const files = Object.keys(ctx.snapshot.files).filter(k => k.startsWith(prefix));
    
    // Generate relative paths for the tree
    const relPaths = files.map(f => f.slice(prefix.length)).filter(p => !!p);
    
    if (relPaths.length > 0) {
        parts.push('#### Files Tree\n\n```\n');
        parts.push(generateTreeString(relPaths));
        parts.push('```\n\n');
    }
    
    for (const f of files) {
      const entry = ctx.snapshot.files[f];
      const relPath = f.slice(prefix.length); // Display simplified path inside section
      parts.push(`#### File: \`${relPath}\`\n`);
      if (!entry.exists) {
        parts.push(`(missing)\n`);
      } else if (entry.isBinary) {
        parts.push(`(binary)\n`);
      } else {
        const text = scrubContent(entry.text || '');
        parts.push('````\n');
        parts.push(text);
        if (!text.endsWith('\n')) parts.push('\n');
        parts.push('````\n\n');
      }
    }
  }
  return parts.join('');
}

export function renderWorkspaceFiles(ctx: TemplateContext): string {
  const parts: string[] = [`## User Workspace Files (For you to change)\n`];

  // Collect valid included files first
  const includedFiles: string[] = [];
  for (const rel of ctx.snapshot.includedFiles || []) {
    // Exclude context folder files from this section
    if (rel.startsWith('context/')) continue;
    
    // Only include files that actually exist in the snapshot map
    if (ctx.snapshot.files[rel]) {
        includedFiles.push(rel);
    }
  }

  // Print tree structure for workspace files
  if (includedFiles.length > 0) {
      parts.push('\n#### Files Tree\n\n```\n');
      parts.push(generateTreeString(includedFiles));
      parts.push('```\n');
  }

  for (const rel of includedFiles) {
    const entry = ctx.snapshot.files[rel];
    // entry guaranteed to exist by loop above

    parts.push(`\n### File: \`${rel}\`\n`);

    if (!entry.exists) {
      parts.push(`(missing on disk)\n`);
      continue;
    }

    if (entry.isBinary) {
      const note = entry.note ? ` (${entry.note})` : '';
      parts.push(`(binary file omitted${note})\n`);
      continue;
    }

    const content = scrubContent(entry.text || '');
    parts.push('````text\n');
    parts.push(content);
    if (!content.endsWith('\n')) parts.push('\n');
    parts.push('````\n');
  }
  return parts.join('');
}

