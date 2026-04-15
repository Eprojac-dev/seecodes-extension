type VscodeApi = {
  postMessage: (msg: unknown) => void;
  getState: () => unknown;
  setState: (state: unknown) => void;
};

let vscodeApiInstance: VscodeApi | null = null;

export function getVscodeApi(): VscodeApi | null {
  if (typeof window === "undefined") return null;
  if (vscodeApiInstance) return vscodeApiInstance;
  if ((window as any).acquireVsCodeApi) {
    vscodeApiInstance = (window as any).acquireVsCodeApi();
    return vscodeApiInstance;
  }
  return null;
}

