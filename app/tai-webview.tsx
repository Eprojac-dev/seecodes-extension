"use client";

import { createRoot } from "react-dom/client";
import { Component, ErrorInfo, ReactNode } from "react";
import { TaiApp } from "@/components/tai/tai-app";
import { useTaiBridge } from "@/components/tai/use-tai-bridge";
import { getVscodeApi } from "@/lib/vs-code-api";
import { redactSensitiveText } from "@/lib/security";

// --- Enhanced Logging to pipe logs to VS Code Output ---
// We acquire the API once using the safe getter
const vscode = getVscodeApi();

// Preserve original console methods before we override them.
const originalConsoleLog = console.log;
const originalConsoleWarn = console.warn;
const originalConsoleError = console.error;

function serializeLogArg(arg: unknown): string {
    if (arg instanceof Error) {
        return `${arg.name}: ${arg.message}${arg.stack ? `\n${arg.stack}` : ""}`;
    }

    if (typeof arg === "string") {
        return arg;
    }

    try {
        return JSON.stringify(arg);
    } catch {
        return String(arg);
    }
}

function postLog(message: string, level: 'info'|'warn'|'error' = 'info') {
    const safeMessage = redactSensitiveText(message);

    if (vscode) {
        vscode.postMessage({ type: 'log', value: safeMessage, level });
    } else {
        originalConsoleWarn('[WebView Log]', level, safeMessage);
    }
}

// Intercept console calls to forward them to the host extension
console.log = (...args) => {
    originalConsoleLog(...args);
    postLog(args.map(serializeLogArg).join(' '), 'info');
};
console.warn = (...args) => {
    originalConsoleWarn(...args);
    postLog(args.map(serializeLogArg).join(' '), 'warn');
};
console.error = (...args) => {
    originalConsoleError(...args);
    postLog(args.map(serializeLogArg).join(' '), 'error');
};

// --- Global Error Boundary for Black Screen Fix ---
class ErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; error: Error | null; errorInfo: ErrorInfo | null }> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // Log fatal error to VS Code Output
    console.error("Uncaught error in TaiWebview:", error, errorInfo);
    this.setState({ error, errorInfo });
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center min-h-screen p-6 bg-background text-destructive text-center">
          <h2 className="text-xl font-bold mb-4">Something went wrong.</h2>
          <p className="text-sm mb-4 text-muted-foreground">
             The task view crashed. Please check the "SeeCodes" logs in the Output panel.
          </p>
          <div className="w-full max-w-2xl bg-muted/50 p-4 rounded text-left overflow-auto max-h-[300px] border border-border">
             <pre className="text-xs font-mono whitespace-pre-wrap text-destructive">
                {this.state.error?.toString()}
             </pre>
             {this.state.error?.stack && (
                 <pre className="mt-2 text-[10px] font-mono whitespace-pre-wrap text-muted-foreground">
                    {this.state.error.stack}
                 </pre>
             )}
             {this.state.errorInfo?.componentStack && (
                 <pre className="mt-2 text-[10px] font-mono whitespace-pre-wrap text-muted-foreground border-t border-border pt-2">
                    Component Stack:
                    {this.state.errorInfo.componentStack}
                 </pre>
             )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

function TaiWebviewRoot() {
  const bridge = useTaiBridge();
  return <TaiApp bridge={bridge} />;
}

// Theme synchronization with VS Code
function syncTheme() {
  const body = document.body;
  // Check for dark theme classes
  const isDark = body.classList.contains('vscode-dark') || body.classList.contains('vscode-high-contrast');
  
  // Tailwind v4 uses .dark class selector for dark mode by default/configuration
  if (isDark) {
    document.documentElement.classList.add('dark');
  } else {
    document.documentElement.classList.remove('dark');
  }
}

// Initial sync
syncTheme();

// Observe body for class changes (theme switching in VS Code)
const observer = new MutationObserver(syncTheme);
observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <ErrorBoundary>
        <TaiWebviewRoot />
    </ErrorBoundary>
  );
}
