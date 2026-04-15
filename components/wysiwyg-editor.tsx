"use client";

import React, {
  useState,
  useRef,
  useCallback,
  useEffect,
} from "react";
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Link2,
  List,
  ListOrdered,
  Quote,
  Code,
  Heading1,
  Heading2,
  Heading3,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Undo2,
  Redo2,
  Type,
  Highlighter,
  RemoveFormatting,
  ChevronDown,
  ZoomIn,
  ZoomOut,
  Table,
  Plus,
  Minus,
  Trash2,
  RowsIcon,
  ColumnsIcon,
  Languages,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { ContextMenu } from "@/components/context-menu";
import { AIInputBar } from "@/components/ai-input-bar";
import { useHistoryStore } from "@/lib/history-store";

interface WYSIWYGEditorProps {
  initialContent: string;
  onContentChange?: (content: string) => void;
  externalContent?: string;
  onAiAction?: (
    action: string,
    selectedText: string,
    customPrompt?: string
  ) => Promise<string>;
  isProcessing?: boolean;
}

const formatTools = [
  { icon: Bold, command: "bold", label: "Bold", shortcut: "⌘B" },
  { icon: Italic, command: "italic", label: "Italic", shortcut: "⌘I" },
  { icon: Underline, command: "underline", label: "Underline", shortcut: "⌘U" },
  { icon: Strikethrough, command: "strikeThrough", label: "Strikethrough" },
  { icon: Code, command: "code", label: "Inline Code" },
];

const alignTools = [
  { icon: AlignLeft, command: "justifyLeft", label: "Align Left" },
  { icon: AlignCenter, command: "justifyCenter", label: "Center" },
  { icon: AlignRight, command: "justifyRight", label: "Align Right" },
];

const listTools = [
  { icon: List, command: "insertUnorderedList", label: "Bullet List" },
  { icon: ListOrdered, command: "insertOrderedList", label: "Numbered List" },
];

const headingOptions = [
  { label: "Paragraph", tag: "p", icon: Type },
  { label: "Heading 1", tag: "h1", icon: Heading1 },
  { label: "Heading 2", tag: "h2", icon: Heading2 },
  { label: "Heading 3", tag: "h3", icon: Heading3 },
  { label: "Quote", tag: "blockquote", icon: Quote },
];

const highlightColors = [
  { name: "Yellow", color: "#fef08a" },
  { name: "Green", color: "#bbf7d0" },
  { name: "Blue", color: "#bfdbfe" },
  { name: "Pink", color: "#fbcfe8" },
  { name: "Orange", color: "#fed7aa" },
];

const commonLanguages = [
  "typescript", "javascript", "python", "json", "html", "css", "java", "csharp", "go", "rust", "sql", "shell"
];

export function WYSIWYGEditor({
  initialContent,
  onContentChange,
  externalContent,
  onAiAction,
  isProcessing: externalProcessing,
}: WYSIWYGEditorProps) {
  const [fontSize, setFontSize] = useState(16);
  const { addItem } = useHistoryStore();
  const lastContentRef = useRef<string>("");
  const editorRef = useRef<HTMLDivElement>(null);

  const [activeFormats, setActiveFormats] = useState<Set<string>>(new Set());
  const [currentHeading, setCurrentHeading] = useState("Paragraph");
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    text: string;
  } | null>(null);
  const [highlightedElement, setHighlightedElement] =
    useState<HTMLElement | null>(null);
  const [selectedText, setSelectedText] = useState<string>("");
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [savedSelection, setSavedSelection] = useState<Range | null>(null);
  const [aiProcessing, setAiProcessing] = useState(false);

  const isEditorDisabled = aiProcessing || !!externalProcessing;

  // Table state
  const [activeTable, setActiveTable] = useState<HTMLTableElement | null>(null);
  const [tableToolbarPos, setTableToolbarPos] = useState<{ x: number; y: number } | null>(null);

  // Code Block state
  const [activeCodeBlock, setActiveCodeBlock] = useState<HTMLElement | null>(null);
  const [codeToolbarPos, setCodeToolbarPos] = useState<{ x: number; y: number } | null>(null);

  const historyRef = useRef<{ past: string[]; future: string[] }>({
    past: [],
    future: [],
  });

  // Parse markdown to HTML for initial content
  const parseMarkdownToHTML = useCallback((md: string): string => {
    // Normalize newlines to LF for consistent regex matching
    let html = md.replace(/\r\n/g, '\n');

    // Extract and strip reference definitions
    const defs = new Map<string, string>();
    const defRegex = /^\[([^\]]+)\]:\s+(.+)$/gm;
    let match;
    while ((match = defRegex.exec(html)) !== null) {
      defs.set(match[1], match[2].trim());
    }
    html = html.replace(defRegex, '');

    // Images
    html = html.replace(/!\[([^\]]*)\]\[([^\]]+)\]/g, (m, alt, ref) => {
        const url = defs.get(ref);
        return url ? `![${alt}](${url})` : m; 
    });
    html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" />');

    // Links
    html = html.replace(/\[([^\]]+)\]\[([^\]]+)\]/g, (m, text, ref) => {
        const url = defs.get(ref);
        return url ? `[${text}](${url})` : m;
    });
    html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');

    // Code blocks (Monaco-style rendering)
    html = html.replace(/```(\w*)\n([\s\S]*?)```/g, (match, lang, code) => {
       const language = lang || 'text';
       return `<pre class="slack-code-block" data-language="${language}"><code>${code}</code></pre>`;
    });

    // Tables
    html = html.replace(/(^\|.*\|\n\|[-:| ]+\|\n(?:\|.*\|\n?)*)/gm, (match) => {
      const rows = match.trim().split('\n');
      if (rows.length < 2) return match;

      const headerRow = rows[0];
      const bodyRows = rows.slice(2);

      const headerCells = headerRow.split('|').filter((c: string) => c.trim() !== '');
      const headerHtml = `<tr>${headerCells.map((c: string) => `<th>${c.trim()}</th>`).join('')}</tr>`;

      const bodyHtml = bodyRows.map((row: string) => {
        const cells = row.split('|').filter((c: string) => c.trim() !== '');
        if (cells.length === 0) return '';
        return `<tr>${cells.map((c: string) => `<td>${c.trim()}</td>`).join('')}</tr>`;
      }).join('');

      return `<table><thead>${headerHtml}</thead><tbody>${bodyHtml}</tbody></table>`;
    });

    // Headers
    html = html.replace(/^### (.*)$/gm, '<h3>$1</h3>');
    html = html.replace(/^## (.*)$/gm, '<h2>$1</h2>');
    html = html.replace(/^# (.*)$/gm, '<h1>$1</h1>');

    // Text formatting
    html = html.replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>');
    html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/\*(.*?)\*/g, '<em>$1</em>');
    html = html.replace(/~~(.*?)~~/g, '<del>$1</del>');

    // Inline Code
    html = html.replace(/`([^`]+)`/g, '<code class="slack-code-inline">$1</code>');

    // Blockquotes
    html = html.replace(/^> (.*)$/gm, '<blockquote>$1</blockquote>');

    // Lists
    html = html.replace(/^(- \[[ x]\] .+\n?)+/gm, (match) => {
      const items = match.trim().split('\n').map(item => {
        const isChecked = item.includes('[x]');
        const text = item.replace(/^- \[[ x]\] /, '');
        return `<li class="task-item"><label><input type="checkbox" ${isChecked ? 'checked' : ''} /><span>${text}</span></label></li>`;
      }).join('');
      return `<ul class="task-list">${items}</ul>`;
    });

    html = html.replace(/^(\d+\. .+\n?)+/gm, (match) => {
      const items = match.trim().split('\n').map(item => 
        `<li>${item.replace(/^\d+\. /, '')}</li>`
      ).join('');
      return `<ol>${items}</ol>`;
    });

    html = html.replace(/^(- (?!\[[ x]\]).+\n?)+/gm, (match) => {
      const items = match.trim().split('\n').map(item => 
        `<li>${item.replace(/^- /, '')}</li>`
      ).join('');
      return `<ul>${items}</ul>`;
    });

    // Paragraphs
    html = html.replace(/^(?!<[a-z]|$)(.+)$/gm, '<p>$1</p>');

    return html;
  }, []);

  const renderContentForEditor = useCallback((content: string): string => {
    const trimmed = String(content || "").trim();
    if (!trimmed) return "";
    const hasRefs = /^\[[^\]]+\]:\s+data:/m.test(content);
    const startsWithHtml = /^\s*<(!DOCTYPE|html|head|body|div|span|p|h[1-6]|ul|ol|li|table|thead|tbody|tr|th|td|blockquote|pre|code)/i.test(trimmed);
    return hasRefs || !startsWithHtml ? parseMarkdownToHTML(content) : content;
  }, [parseMarkdownToHTML]);

  // Initialize editor content
  useEffect(() => {
    if (editorRef.current && !editorRef.current.innerHTML) {
      const html = renderContentForEditor(initialContent);
      editorRef.current.innerHTML = html;
      lastContentRef.current = html;
    }
  }, [initialContent, renderContentForEditor]);

  // Handle external content updates
  useEffect(() => {
    if (externalContent && editorRef.current && externalContent !== lastContentRef.current) {
      const html = renderContentForEditor(externalContent);
      editorRef.current.innerHTML = html;
      lastContentRef.current = html;
    }
  }, [externalContent, renderContentForEditor]);

  const saveToHistory = useCallback(() => {
    if (editorRef.current) {
      historyRef.current.past.push(editorRef.current.innerHTML);
      historyRef.current.future = [];
      if (historyRef.current.past.length > 50) {
        historyRef.current.past.shift();
      }
    }
  }, []);

  const handleUndo = useCallback(() => {
    if (historyRef.current.past.length > 1 && editorRef.current) {
      const current = historyRef.current.past.pop()!;
      historyRef.current.future.push(current);
      const prev = historyRef.current.past[historyRef.current.past.length - 1];
      editorRef.current.innerHTML = prev || "";
      if (onContentChange) onContentChange(prev || "");
    }
  }, [onContentChange]);

  const handleRedo = useCallback(() => {
    if (historyRef.current.future.length > 0 && editorRef.current) {
      const next = historyRef.current.future.pop()!;
      historyRef.current.past.push(next);
      editorRef.current.innerHTML = next;
      if (onContentChange) onContentChange(next);
    }
  }, [onContentChange]);

  const execCommand = useCallback((command: string, value?: string) => {
    if (isEditorDisabled) return;
    document.execCommand(command, false, value);
    editorRef.current?.focus();
    updateActiveFormats();
    saveToHistory();
    handleInput();
  }, [saveToHistory, isEditorDisabled]);

  const applyHighlight = useCallback((color: string) => {
    if (isEditorDisabled) return;
    document.execCommand("backColor", false, color);
    editorRef.current?.focus();
    saveToHistory();
    handleInput();
  }, [saveToHistory, isEditorDisabled]);

  const applyHeading = useCallback((tag: string) => {
    if (isEditorDisabled) return;
    document.execCommand("formatBlock", false, `<${tag}>`);
    setCurrentHeading(headingOptions.find((h) => h.tag === tag)?.label || "Paragraph");
    editorRef.current?.focus();
    saveToHistory();
    handleInput();
  }, [saveToHistory, isEditorDisabled]);

  const applyInlineCode = useCallback(() => {
    if (isEditorDisabled) return;
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      const selectedText = range.toString();
      if (selectedText) {
        const code = document.createElement("code");
        code.className = "slack-code-inline";
        code.textContent = selectedText;
        range.deleteContents();
        range.insertNode(code);
        saveToHistory();
        handleInput();
      }
    }
  }, [saveToHistory, isEditorDisabled]);

  const insertLink = useCallback(() => {
    if (isEditorDisabled) return;
    if (linkUrl && savedSelection) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(savedSelection);
      document.execCommand("createLink", false, linkUrl);

      const links = editorRef.current?.querySelectorAll(`a[href="${linkUrl}"]`);
      links?.forEach((link) => {
        (link as HTMLAnchorElement).target = "_blank";
      });

      setLinkUrl("");
      setLinkPopoverOpen(false);
      setSavedSelection(null);
      saveToHistory();
      handleInput();
    }
  }, [linkUrl, savedSelection, saveToHistory, isEditorDisabled]);

  const handleLinkClick = useCallback(() => {
    if (isEditorDisabled) return;
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      setSavedSelection(selection.getRangeAt(0).cloneRange());
    }
    setLinkPopoverOpen(true);
  }, [isEditorDisabled]);

  const removeFormatting = useCallback(() => {
    if (isEditorDisabled) return;
    document.execCommand("removeFormat", false);
    editorRef.current?.focus();
    saveToHistory();
    handleInput();
  }, [saveToHistory, isEditorDisabled]);

  // Table operations
  const insertTable = useCallback(() => {
    if (isEditorDisabled) return;
    const table = `
      <table>
        <thead>
          <tr><th>Header 1</th><th>Header 2</th><th>Header 3</th></tr>
        </thead>
        <tbody>
          <tr><td>Cell 1</td><td>Cell 2</td><td>Cell 3</td></tr>
          <tr><td>Cell 4</td><td>Cell 5</td><td>Cell 6</td></tr>
        </tbody>
      </table>
    `;
    document.execCommand("insertHTML", false, table);
    saveToHistory();
    handleInput();
  }, [saveToHistory, isEditorDisabled]);

  const addTableRow = useCallback(() => {
    if (!activeTable || isEditorDisabled) return;
    const tbody = activeTable.querySelector("tbody");
    if (!tbody) return;

    const lastRow = tbody.lastElementChild as HTMLTableRowElement;
    const cellCount = lastRow?.cells.length || 3;
    const newRow = document.createElement("tr");
    for (let i = 0; i < cellCount; i++) {
      const cell = document.createElement("td");
      cell.textContent = "New cell";
      newRow.appendChild(cell);
    }
    tbody.appendChild(newRow);
    saveToHistory();
    handleInput();
  }, [activeTable, saveToHistory, isEditorDisabled]);

  const removeTableRow = useCallback(() => {
    if (!activeTable || isEditorDisabled) return;
    const tbody = activeTable.querySelector("tbody");
    if (!tbody || tbody.children.length <= 1) return;
    tbody.removeChild(tbody.lastElementChild!);
    saveToHistory();
    handleInput();
  }, [activeTable, saveToHistory, isEditorDisabled]);

  const addTableColumn = useCallback(() => {
    if (!activeTable || isEditorDisabled) return;
    const rows = activeTable.querySelectorAll("tr");
    rows.forEach((row, index) => {
      const cell = document.createElement(index === 0 ? "th" : "td");
      cell.textContent = index === 0 ? "New Header" : "New cell";
      row.appendChild(cell);
    });
    saveToHistory();
    handleInput();
  }, [activeTable, saveToHistory, isEditorDisabled]);

  const removeTableColumn = useCallback(() => {
    if (!activeTable || isEditorDisabled) return;
    const rows = activeTable.querySelectorAll("tr");
    if (!rows.length) return;
    const firstRow = rows[0];
    if (firstRow.children.length <= 1) return;

    rows.forEach((row) => {
      if (row.lastElementChild) {
        row.removeChild(row.lastElementChild);
      }
    });
    saveToHistory();
    handleInput();
  }, [activeTable, saveToHistory, isEditorDisabled]);

  const deleteTable = useCallback(() => {
    if (!activeTable || isEditorDisabled) return;
    activeTable.remove();
    setActiveTable(null);
    setTableToolbarPos(null);
    saveToHistory();
    handleInput();
  }, [activeTable, saveToHistory, isEditorDisabled]);

  // Code Block operations
  const setCodeLanguage = useCallback((lang: string) => {
      if (!activeCodeBlock || isEditorDisabled) return;
      activeCodeBlock.setAttribute("data-language", lang);
      saveToHistory();
      handleInput();
  }, [activeCodeBlock, saveToHistory, isEditorDisabled]);

  const handleEditorClick = useCallback((e: React.MouseEvent) => {
    if (isEditorDisabled) return;
    const target = e.target as HTMLElement;

    // Table detection
    const table = target.closest("table") as HTMLTableElement | null;
    if (table && editorRef.current?.contains(table)) {
      setActiveTable(table);
      const rect = table.getBoundingClientRect();
      const editorRect = editorRef.current.getBoundingClientRect();
      setTableToolbarPos({
        x: rect.left - editorRect.left + rect.width / 2,
        y: rect.top - editorRect.top - 10,
      });
      // Clear code block state
      setActiveCodeBlock(null);
      setCodeToolbarPos(null);
    } else {
      setActiveTable(null);
      setTableToolbarPos(null);
    }

    // Code Block detection
    const pre = target.closest("pre");
    if (pre && pre.classList.contains("slack-code-block") && editorRef.current?.contains(pre)) {
        setActiveCodeBlock(pre);
        const rect = pre.getBoundingClientRect();
        const editorRect = editorRef.current.getBoundingClientRect();
        setCodeToolbarPos({
            x: rect.left - editorRect.left + rect.width - 20, // Align right
            y: rect.top - editorRect.top - 10,
        });
        // Clear table state
        setActiveTable(null);
        setTableToolbarPos(null);
    } else {
        if (!table) { // If neither table nor code block
            setActiveCodeBlock(null);
            setCodeToolbarPos(null);
        }
    }

  }, [isEditorDisabled]);

  const updateActiveFormats = useCallback(() => {
    const formats = new Set<string>();
    if (document.queryCommandState("bold")) formats.add("bold");
    if (document.queryCommandState("italic")) formats.add("italic");
    if (document.queryCommandState("underline")) formats.add("underline");
    if (document.queryCommandState("strikeThrough")) formats.add("strikeThrough");
    if (document.queryCommandState("insertUnorderedList")) formats.add("insertUnorderedList");
    if (document.queryCommandState("insertOrderedList")) formats.add("insertOrderedList");
    setActiveFormats(formats);

    const block = document.queryCommandValue("formatBlock");
    const heading = headingOptions.find((h) => h.tag === block.toLowerCase());
    setCurrentHeading(heading?.label || "Paragraph");
  }, []);

  const handleSelectionChange = useCallback(() => {
    updateActiveFormats();
    const selection = window.getSelection();
    const text = selection?.toString().trim();
    if (text && text.length > 0) {
      setSelectedText(text);
    }
  }, [updateActiveFormats]);

  const getParagraphFromPoint = useCallback((x: number, y: number): HTMLElement | null => {
    const elements = document.elementsFromPoint(x, y);
    for (const el of elements) {
      if (
        el.tagName === "P" ||
        el.tagName === "H1" ||
        el.tagName === "H2" ||
        el.tagName === "H3" ||
        el.tagName === "LI" ||
        el.tagName === "BLOCKQUOTE" ||
        el.tagName === "PRE" ||
        el.tagName === "TD" ||
        el.tagName === "TH"
      ) {
        return el as HTMLElement;
      }
    }
    return null;
  }, []);

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    if (isEditorDisabled) return;
    e.preventDefault();

    const selection = window.getSelection();
    let text = selection?.toString().trim() || "";

    if (!text) {
      const paragraph = getParagraphFromPoint(e.clientX, e.clientY);
      if (paragraph) {
        text = paragraph.textContent || "";
        if (highlightedElement) {
          highlightedElement.classList.remove(
            "ring-2",
            "ring-accent",
            "ring-offset-2",
            "ring-offset-background",
            "rounded"
          );
        }
        paragraph.classList.add(
          "ring-2",
          "ring-accent",
          "ring-offset-2",
          "ring-offset-background",
          "rounded"
        );
        setHighlightedElement(paragraph);

        const range = document.createRange();
        range.selectNodeContents(paragraph);
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    }

    if (text) {
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        text: text,
      });
      setSelectedText(text);
    }
  }, [getParagraphFromPoint, highlightedElement, isEditorDisabled]);

  const clearHighlight = useCallback(() => {
    if (highlightedElement) {
      highlightedElement.classList.remove(
        "ring-2",
        "ring-accent",
        "ring-offset-2",
        "ring-offset-background",
        "rounded"
      );
      setHighlightedElement(null);
    }
  }, [highlightedElement]);

  const applyAiDocumentUpdate = useCallback((newContent: string, actionLabel?: string) => {
    if (!editorRef.current) return;

    const contentBefore = editorRef.current.innerHTML;
    const html = renderContentForEditor(newContent);

    if (contentBefore === html) return;

    historyRef.current.past.push(contentBefore);
    historyRef.current.future = [];

    editorRef.current.innerHTML = html;
    lastContentRef.current = html;

    historyRef.current.past.push(html);
    if (historyRef.current.past.length > 50) {
      historyRef.current.past.shift();
    }

    if (onContentChange) onContentChange(html);

    addItem(
      "ai-task",
      actionLabel || "AI Edit",
      `Applied AI ${actionLabel || "edit"} to research document`,
      contentBefore,
      html
    );
  }, [onContentChange, addItem, renderContentForEditor]);

  const runAiCommand = useCallback(
    async (command: string, text: string, customPrompt?: string) => {
      if (!onAiAction) return null;
      setAiProcessing(true);
      try {
        const result = await onAiAction(command, text, customPrompt);
        return result;
      } catch (e) {
        console.error("AI Action failed", e);
        return null;
      } finally {
        setAiProcessing(false);
      }
    },
    [onAiAction]
  );

  const handleApplyChange = useCallback((newText: string, action?: string) => {
    if (isEditorDisabled) return;
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && editorRef.current) {
      const contentBefore = editorRef.current.innerHTML;
      const range = selection.getRangeAt(0);
      range.deleteContents();

      const span = document.createElement("span");
      span.innerText = newText;
      range.insertNode(span);

      const contentAfter = editorRef.current.innerHTML;

      addItem(
        "ai-task",
        action || "AI Edit",
        `Applied AI ${action?.toLowerCase() || "edit"} to selection`,
        contentBefore,
        contentAfter
      );
      lastContentRef.current = contentAfter;
      saveToHistory();
      handleInput();
    }
    clearHighlight();
  }, [addItem, saveToHistory, clearHighlight, isEditorDisabled]);

  const handleContextAction = useCallback(
    async (action: string) => {
      const text = contextMenu?.text || "";

      if (action === "copy") {
        navigator.clipboard.writeText(text);
        clearHighlight();
      } else {
        if (isEditorDisabled) return;
        const result = await runAiCommand(action, text);
        if (result) {
          applyAiDocumentUpdate(result, action);
        }
        clearHighlight();
      }
      setContextMenu(null);
      setSelectedText("");
    },
    [contextMenu, clearHighlight, runAiCommand, applyAiDocumentUpdate, isEditorDisabled]
  );

  const handleClearSelection = useCallback(() => {
    setSelectedText("");
    clearHighlight();
    window.getSelection()?.removeAllRanges();
  }, [clearHighlight]);

  const handleInput = useCallback(() => {
    if (editorRef.current && onContentChange) {
      const html = editorRef.current.innerHTML;
      if (html !== lastContentRef.current) {
        lastContentRef.current = html;
        onContentChange(html);
      }
    }
  }, [onContentChange]);

  const handleBlurWithTracking = useCallback(() => {
    // optional tracking logic
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!editorRef.current?.contains(document.activeElement)) return;

      if (e.metaKey || e.ctrlKey) {
        switch (e.key.toLowerCase()) {
          case "b":
            e.preventDefault();
            execCommand("bold");
            break;
          case "i":
            e.preventDefault();
            execCommand("italic");
            break;
          case "u":
            e.preventDefault();
            execCommand("underline");
            break;
          case "z":
            e.preventDefault();
            if (e.shiftKey) {
              handleRedo();
            } else {
              handleUndo();
            }
            break;
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [execCommand, handleUndo, handleRedo]);

  useEffect(() => {
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => document.removeEventListener("selectionchange", handleSelectionChange);
  }, [handleSelectionChange]);

  return (
    <TooltipProvider delayDuration={0}>
      <div className="relative flex h-full flex-col overflow-hidden">
        {/* Formatting Toolbar */}
        <div className="flex flex-wrap items-center gap-1 border-b border-border bg-card px-4 py-2">
          {/* Undo/Redo */}
          <div className="flex items-center gap-0.5 border-r border-border pr-2 mr-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  onClick={handleUndo}
                  disabled={isEditorDisabled}
                >
                  <Undo2 className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Undo (⌘Z)</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  onClick={handleRedo}
                  disabled={isEditorDisabled}
                >
                  <Redo2 className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Redo (⌘⇧Z)</TooltipContent>
            </Tooltip>
          </div>

          {/* Heading Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className="h-8 gap-1 px-3 text-sm text-muted-foreground hover:text-foreground"
                disabled={isEditorDisabled}
              >
                {currentHeading}
                <ChevronDown className="h-3 w-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              {headingOptions.map((option) => (
                <DropdownMenuItem
                  key={option.tag}
                  onClick={() => applyHeading(option.tag)}
                  className="gap-2"
                  disabled={isEditorDisabled}
                >
                  <option.icon className="h-4 w-4" />
                  {option.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <div className="mx-1 h-6 w-px bg-border" />

          {/* Format Tools */}
          {formatTools.map((tool) => (
            <Tooltip key={tool.command}>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "h-8 w-8 text-muted-foreground hover:text-foreground",
                    activeFormats.has(tool.command) && "bg-secondary text-foreground"
                  )}
                  onClick={() => {
                    if (tool.command === "code") {
                      applyInlineCode();
                    } else {
                      execCommand(tool.command);
                    }
                  }}
                  disabled={isEditorDisabled}
                >
                  <tool.icon className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {tool.label}
                {tool.shortcut && ` (${tool.shortcut})`}
              </TooltipContent>
            </Tooltip>
          ))}

          {/* Highlight Color Picker */}
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                disabled={isEditorDisabled}
              >
                <Highlighter className="h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-2" align="start">
              <div className="flex gap-1">
                {highlightColors.map((color) => (
                  <button
                    key={color.name}
                    className="h-6 w-6 rounded border border-border transition-transform hover:scale-110"
                    style={{ backgroundColor: color.color }}
                    onClick={() => applyHighlight(color.color)}
                    title={color.name}
                    disabled={isEditorDisabled}
                  />
                ))}
              </div>
            </PopoverContent>
          </Popover>

          <div className="mx-1 h-6 w-px bg-border" />

          {/* Link */}
          <Popover open={linkPopoverOpen} onOpenChange={setLinkPopoverOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                onClick={handleLinkClick}
                disabled={isEditorDisabled}
              >
                <Link2 className="h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-80 p-3" align="start">
              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium text-foreground">
                  Insert Link
                </label>
                <input
                  type="url"
                  placeholder="https://example.com"
                  value={linkUrl}
                  onChange={(e) => setLinkUrl(e.target.value)}
                  className="h-9 rounded-md border border-border bg-input px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-accent"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      insertLink();
                    }
                  }}
                  disabled={isEditorDisabled}
                />
                <Button size="sm" onClick={insertLink} disabled={!linkUrl || isEditorDisabled}>
                  Insert
                </Button>
              </div>
            </PopoverContent>
          </Popover>

          <div className="mx-1 h-6 w-px bg-border" />

          {/* List Tools */}
          {listTools.map((tool) => (
            <Tooltip key={tool.command}>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "h-8 w-8 text-muted-foreground hover:text-foreground",
                    activeFormats.has(tool.command) && "bg-secondary text-foreground"
                  )}
                  onClick={() => execCommand(tool.command)}
                  disabled={isEditorDisabled}
                >
                  <tool.icon className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{tool.label}</TooltipContent>
            </Tooltip>
          ))}

          <div className="mx-1 h-6 w-px bg-border" />

          {/* Align Tools */}
          {alignTools.map((tool) => (
            <Tooltip key={tool.command}>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  onClick={() => execCommand(tool.command)}
                  disabled={isEditorDisabled}
                >
                  <tool.icon className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{tool.label}</TooltipContent>
            </Tooltip>
          ))}

          <div className="mx-1 h-6 w-px bg-border" />

          {/* Table */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                onClick={insertTable}
                disabled={isEditorDisabled}
              >
                <Table className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Insert Table</TooltipContent>
          </Tooltip>

          {/* Remove Formatting */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                onClick={removeFormatting}
                disabled={isEditorDisabled}
              >
                <RemoveFormatting className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Remove Formatting</TooltipContent>
          </Tooltip>

          {/* Spacer */}
          <div className="flex-1" />

          {/* Font Size */}
          <div className="flex items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground"
                  onClick={() => setFontSize(Math.max(12, fontSize - 2))}
                  disabled={isEditorDisabled}
                >
                  <ZoomOut className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Decrease Font Size</TooltipContent>
            </Tooltip>
            <span className="min-w-[3rem] text-center text-xs text-muted-foreground">
              {fontSize}px
            </span>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground"
                  onClick={() => setFontSize(Math.min(24, fontSize + 2))}
                  disabled={isEditorDisabled}
                >
                  <ZoomIn className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Increase Font Size</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* Editor Content */}
        <div className="flex-1 overflow-y-auto bg-background pb-40">
          <div className="relative">
            <div
              ref={editorRef}
              contentEditable={!isEditorDisabled}
              suppressContentEditableWarning
              onInput={handleInput}
              onContextMenu={handleContextMenu}
              onBlur={handleBlurWithTracking}
              onClick={handleEditorClick}
              className={cn(
                "wysiwyg-editor prose dark:prose-invert mx-auto max-w-3xl cursor-text p-6 focus:outline-none",
                isEditorDisabled && "cursor-default"
              )}
              style={{ fontSize: `${fontSize}px` }}
            />

            {/* Table Editing Toolbar */}
            {activeTable && tableToolbarPos && !isEditorDisabled && (
              <div
                className="absolute z-50 flex items-center gap-1 rounded-lg border border-border bg-popover p-1 shadow-lg"
                style={{
                  left: tableToolbarPos.x,
                  top: tableToolbarPos.y,
                  transform: "translate(-50%, -100%)",
                }}
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-foreground"
                      onClick={addTableRow}
                    >
                      <div className="relative">
                        <RowsIcon className="h-4 w-4" />
                        <Plus className="absolute -bottom-1 -right-1 h-2.5 w-2.5" />
                      </div>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Add Row</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-foreground"
                      onClick={removeTableRow}
                    >
                      <div className="relative">
                        <RowsIcon className="h-4 w-4" />
                        <Minus className="absolute -bottom-1 -right-1 h-2.5 w-2.5" />
                      </div>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Remove Row</TooltipContent>
                </Tooltip>
                <div className="mx-0.5 h-4 w-px bg-border" />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-foreground"
                      onClick={addTableColumn}
                    >
                      <div className="relative">
                        <ColumnsIcon className="h-4 w-4" />
                        <Plus className="absolute -bottom-1 -right-1 h-2.5 w-2.5" />
                      </div>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Add Column</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-destructive hover:bg-destructive/10"
                      onClick={removeTableColumn}
                    >
                      <div className="relative">
                        <ColumnsIcon className="h-4 w-4" />
                        <Minus className="absolute -bottom-1 -right-1 h-2.5 w-2.5" />
                      </div>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Remove Column</TooltipContent>
                </Tooltip>
                <div className="mx-0.5 h-4 w-px bg-border" />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-destructive hover:bg-destructive/10"
                      onClick={deleteTable}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Delete Table</TooltipContent>
                </Tooltip>
              </div>
            )}

            {/* Code Block Editing Toolbar */}
            {activeCodeBlock && codeToolbarPos && !isEditorDisabled && (
                <div
                    className="absolute z-50 flex items-center gap-1 rounded-lg border border-border bg-popover p-1 shadow-lg"
                    style={{
                        left: codeToolbarPos.x,
                        top: codeToolbarPos.y,
                        transform: "translate(-100%, -100%)",
                    }}
                >
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                            >
                                <Languages className="h-3 w-3" />
                                {activeCodeBlock.dataset.language || "text"}
                                <ChevronDown className="h-3 w-3 opacity-50" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48 max-h-60 overflow-y-auto">
                            {commonLanguages.map((lang) => (
                                <DropdownMenuItem
                                    key={lang}
                                    onClick={() => setCodeLanguage(lang)}
                                    className="gap-2"
                                >
                                    {lang}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            )}
          </div>
        </div>

        {/* Editor Styles */}
        <style jsx global>{`
          .wysiwyg-editor {
            min-height: 100%;
          }
          /* ... (existing styles) ... */
          .wysiwyg-editor table {
            width: 100%;
            border-collapse: collapse;
            margin: 1.5em 0;
            font-size: 0.9em;
          }
          .wysiwyg-editor th,
          .wysiwyg-editor td {
            border: 1px solid var(--border);
            padding: 0.75em 1em;
            text-align: left;
          }
          .wysiwyg-editor th {
            background: var(--secondary);
            font-weight: 600;
            color: var(--foreground);
          }
          .slack-code-block {
             position: relative;
          }
          .slack-code-block:hover {
             border-color: var(--ring);
          }
          /* ... */
        `}</style>

        {/* Persistent AI Input Bar */}
        <AIInputBar
          selectedText={selectedText}
          onClearSelection={handleClearSelection}
          onApplyChange={onAiAction ? applyAiDocumentUpdate : handleApplyChange}
          onUndo={handleUndo}
          onRunCommand={
            onAiAction
              ? (command, text, customPrompt) =>
                  runAiCommand(command, text, customPrompt)
              : undefined
          }
          disabled={isEditorDisabled}
        />

        {/* Context Menu */}
        {contextMenu && !isEditorDisabled && (
          <ContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            selectedText={contextMenu.text}
            onClose={() => {
              setContextMenu(null);
              clearHighlight();
            }}
            onAction={handleContextAction}
            onOpenCommand={() => {
              setSelectedText(contextMenu.text);
              setContextMenu(null);
            }}
          />
        )}
      </div>
    </TooltipProvider>
  );
}
