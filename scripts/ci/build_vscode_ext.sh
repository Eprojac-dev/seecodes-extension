#!/usr/bin/env bash

set -euo pipefail

# Build script for VS Code Extension VSIX 
# Usage: ./scripts/ci/build_vscode_ext.sh

ts() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }
log() { echo "[$(ts)] $*"; }

on_error() {
    local exit_code=$?
    echo "::error::Build failed (exit code: ${exit_code})"
    echo "---- Debug: last 200 lines of npm debug log (if any) ----"
    if [[ -f npm-debug.log ]]; then
        tail -n 200 npm-debug.log || true
    else
        echo "(no npm-debug.log present)"
    fi
    echo "---- Debug: directory listing ----"
    ls -la || true
    echo "---- Debug: node_modules (top) ----"
    ls -la node_modules 2>/dev/null | head -n 50 || true
    exit "${exit_code}"
}
trap on_error ERR

echo "========================================================"
echo "[vscode] Build Environment Info"
echo "========================================================"
echo "User: $(whoami)"
echo "PWD: $(pwd)"
echo "Node: $(node -v)"
echo "NPM: $(npm -v)"
echo "========================================================"

EXT_DIR="./"
OUT_DIR="./out/vscode"

log "[vscode] Building extension..."

if [[ ! -d "$EXT_DIR" ]]; then
    echo "::error::Directory $EXT_DIR not found. Run from repo root."
    exit 1
fi

# Clean output directories to ensure fresh build
log "[vscode] Cleaning output directories..."
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

cd "$EXT_DIR"

log "[vscode] Installing dependencies in $EXT_DIR..."
# Note: Dependencies (@tailwindcss/cli, ts-node) are already in package.json
if [[ -f "package-lock.json" ]]; then
    log "[vscode] Using npm ci..."
    npm ci
else
    log "[vscode] Using npm install..."
    npm install
fi

log "[vscode] Running Tests..."
# Verify the VCS fix logic
if [[ -f "src/vcs/test/revert_test.ts" ]]; then
    npx ts-node src/vcs/test/revert_test.ts
else
    echo "Test file not found, skipping."
fi

log "[vscode] Compiling (includes webview bundle)..."
if ! npm run compile -- --pretty false; then
    echo "::error::npm run compile failed"
    echo "---- Debug: tsc output or other info ----"
    npx tsc --version || true
    echo "---- Debug: tsconfig.json ----"
    cat tsconfig.json || true
    exit 1
fi

log "[vscode] Packaging VSIX..."
rm -f "./${OUT_DIR}/seecodes.vsix"

if ! npx vsce package --out "./${OUT_DIR}/seecodes.vsix" --allow-missing-repository; then
    echo "::error::vsce package failed"
    exit 1
fi

log "[vscode] Build complete. Artifact: ${OUT_DIR}/seecodes.vsix"
ls -lh "./${OUT_DIR}/seecodes.vsix"
