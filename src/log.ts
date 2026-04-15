import * as vscode from 'vscode';

export const outputChannel = vscode.window.createOutputChannel('SeeCodes');

function ts(): string {
  return new Date().toISOString();
}

export function formatError(err: unknown): string {
  try {
    if (!err) return '(unknown error)';
    if (err instanceof Error) {
      const name = err.name ? `${err.name}: ` : '';
      return `${name}${err.message}${err.stack ? `\n${err.stack}` : ''}`;
    }
    if (typeof err === 'string') return err;
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function logInfo(msg: string): void {
  outputChannel.appendLine(`[${ts()}] [INFO] ${msg}`);
}

export function logWarn(msg: string): void {
  outputChannel.appendLine(`[${ts()}] [WARN] ${msg}`);
}

export function logError(msg: string, err?: unknown): void {
  outputChannel.appendLine(`[${ts()}] [ERROR] ${msg}`);
  if (err !== undefined) {
    outputChannel.appendLine(`[${ts()}] [ERROR] ${formatError(err)}`);
  }
}

export function showLogs(preserveFocus: boolean = true): void {
  outputChannel.show(preserveFocus);
}
