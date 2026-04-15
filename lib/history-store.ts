import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { getVscodeApi } from "./vs-code-api";

export type HistoryItemType = "ai-task" | "quick-action" | "user-edit";

export interface HistoryItem {
  id: string;
  type: HistoryItemType;
  action: string;
  detail: string;
  timestamp: Date | string; // Date when in-memory, string when persisted
  contentBefore: string;
  contentAfter: string;
}

interface HistoryState {
  items: HistoryItem[];
  currentContent: string;
  addItem: (
    type: HistoryItemType,
    action: string,
    detail: string,
    contentBefore: string,
    contentAfter: string
  ) => void;
  undoItem: (id: string) => string | null;
  setCurrentContent: (content: string) => void;
  clearHistory: () => void;
}

// Custom storage adapter to persist state via VS Code's setState
const vscodeStorage = {
  getItem: (name: string): string | null => {
    const api = getVscodeApi();
    if (!api) return null;
    const state = api.getState() as Record<string, string>;
    return state ? state[name] || null : null;
  },
  setItem: (name: string, value: string) => {
    const api = getVscodeApi();
    if (!api) return;
    const state = (api.getState() as Record<string, string>) || {};
    state[name] = value;
    api.setState(state);
  },
  removeItem: (name: string) => {
    const api = getVscodeApi();
    if (!api) return;
    const state = (api.getState() as Record<string, string>) || {};
    delete state[name];
    api.setState(state);
  },
};

export const useHistoryStore = create<HistoryState>()(
  persist(
    (set, get) => ({
      items: [],
      currentContent: "",

      addItem: (type, action, detail, contentBefore, contentAfter) => {
        const newItem: HistoryItem = {
          id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
          type,
          action,
          detail,
          timestamp: new Date(),
          contentBefore,
          contentAfter,
        };

        set((state) => ({
          items: [newItem, ...state.items].slice(0, 50), // Keep last 50 items
          currentContent: contentAfter,
        }));
      },

      undoItem: (id) => {
        const state = get();
        const itemIndex = state.items.findIndex((item) => item.id === id);

        if (itemIndex === -1) return null;

        const item = state.items[itemIndex];

        // Remove this item and all items after it (more recent)
        const newItems = state.items.slice(itemIndex + 1);

        set({
          items: newItems,
          currentContent: item.contentBefore,
        });

        return item.contentBefore;
      },

      setCurrentContent: (content) => {
        set({ currentContent: content });
      },

      clearHistory: () => {
        set({ items: [], currentContent: "" });
      },
    }),
    {
      name: "tai-history-storage",
      storage: createJSONStorage(() => vscodeStorage),
      // Handle Date object serialization/deserialization if needed,
      // but simplistic JSON stringify usually handles Date as ISO string.
      // We updated the type definition to accept string | Date.
    }
  )
);

// Helper to format relative time
export function formatRelativeTime(dateInput: Date | string): string {
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);

  if (diffSec < 60) return "Just now";
  if (diffMin < 60) return `${diffMin} min ago`;
  if (diffHour < 24) return `${diffHour} hour${diffHour > 1 ? "s" : ""} ago`;
  return date.toLocaleDateString();
}

