import { build } from "esbuild";
import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const root = process.cwd();
const mediaDir = path.join(root, "media");

if (!fs.existsSync(mediaDir)) {
  fs.mkdirSync(mediaDir, { recursive: true });
}

console.log('[Build] Building Webview JS...');

// Use write: false to avoid "invalid argument" errors on Docker/Windows mounts
// by handling file writing manually in Node.js instead of Go syscalls.
const result = await build({
  entryPoints: [path.join(root, "app", "tai-webview.tsx")],
  outfile: path.join(mediaDir, "tai-webview.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  // Enable inline source maps for better debugging in VS Code webview devtools
  sourcemap: "inline",
  // Keep component names for readable stack traces even when minified
  keepNames: true,
  minify: true,
  tsconfig: path.join(root, "tsconfig.json"),
  define: {
    "process.env.NODE_ENV": "\"production\"",
  },
  write: false,
});

// Manually write the output files
for (const file of result.outputFiles) {
  fs.writeFileSync(file.path, file.text);
}

console.log('[Build] Building Webview CSS...');

const cssOut = path.join(mediaDir, "tai-webview.css");
const contentGlob = [
  "app/**/*.{ts,tsx}",
  "components/**/*.{ts,tsx}",
].join(",");

try {
  // Use npx to ensure we use the local tailwindcss binary
  execSync(
    `npx tailwindcss -i app/globals.css -o ${cssOut} --content "${contentGlob}" --minify`,
    { stdio: "inherit", cwd: root }
  );
} catch (e) {
  console.error('[Build] Tailwind build failed:', e.message);
  process.exit(1);
}

console.log('[Build] Webview build complete.');
