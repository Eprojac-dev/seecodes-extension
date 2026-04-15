"use client";

import { useState } from "react";
import {
  ExternalLink,
  Calendar,
  User,
  Tag,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Paperclip,
  ImageIcon,
  X,
  Download,
  ChevronLeft,
  ChevronRight,
  FileText,
  File,
  ZoomIn,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { sanitizeHtmlFragment, sanitizeUrl } from "@/lib/security";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";

interface Attachment {
  type: "image" | "file";
  name: string;
  url: string;
  thumbnail?: string;
  fileType?: string;
  size?: string;
}

interface TaskPanelProps {
  taskId: string;
  title: string;
  status: "open" | "in-progress" | "review" | "done";
  priority: "low" | "medium" | "high" | "critical";
  assignee: string;
  dueDate: string;
  labels: string[];
  project: string;
  description?: string;
  attachments?: Attachment[];
  url?: string;
  onOpenExternal?: (url: string) => void;
}

const statusColors = {
  open: "bg-muted text-muted-foreground",
  "in-progress": "bg-blue-500/10 text-blue-600",
  review: "bg-amber-500/10 text-amber-600",
  done: "bg-emerald-500/10 text-emerald-600",
};

const priorityColors = {
  low: "text-muted-foreground",
  medium: "text-amber-600",
  high: "text-orange-600",
  critical: "text-red-600",
};

const priorityLabels = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

const getFileIcon = (filename: string) => {
  const ext = filename.split('.').pop()?.toLowerCase();
  if (ext === 'pdf') return <FileText className="h-8 w-8 text-red-500" />;
  if (['doc', 'docx'].includes(ext || '')) return <FileText className="h-8 w-8 text-blue-500" />;
  if (['xls', 'xlsx'].includes(ext || '')) return <FileText className="h-8 w-8 text-green-500" />;
  return <File className="h-8 w-8 text-muted-foreground" />;
};

function formatMarkdown(content: string) {
  // Normalize line endings
  let html = content.replace(/\r\n/g, '\n');

  // Pre-process references
  const defs = new Map<string, string>();
  const defRegex = /^\[([^\]]+)\]:\s+(.+)$/gm;
  let match;
  while ((match = defRegex.exec(html)) !== null) {
      defs.set(match[1], match[2].trim());
  }
  // Remove definitions
  html = html.replace(defRegex, '');

  // 1. Process Images first (prevent collision with links)
  // Replaces ![alt][ref] and ![alt](url)
  html = html.replace(/!\[([^\]]*)\]\[([^\]]+)\]/g, (m, alt, ref) => {
      const url = defs.get(ref);
      return url ? `![${alt}](${url})` : m; 
  });
  html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" class="rounded-lg my-2 max-w-full" style="max-height: 300px;" />');

  // 2. Process Links
  // Replaces [text][ref] and [text](url)
  html = html.replace(/\[([^\]]+)\]\[([^\]]+)\]/g, (m, text, ref) => {
      const url = defs.get(ref);
      return url ? `[${text}](${url})` : m;
  });
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" class="text-accent underline hover:text-accent/80">$1</a>');

  // Code blocks (Vivid coloring)
  html = html.replace(/```(\w*)\n([\s\S]*?)```/g, '<pre class="slack-code-block"><code>$2</code></pre>');
  
  // Inline code (Vivid coloring)
  html = html.replace(/`([^`]+)`/g, '<code class="slack-code-inline">$1</code>');

  // Tables
  html = html.replace(/(^\|.*\|\n\|[-:| ]+\|\n(?:\|.*\|\n?)*)/gm, (match) => {
       const rows = match.trim().split('\n');
       if (rows.length < 2) return match;
       
       const head = rows[0].split('|').filter(c => c.trim() !== '').map(c => `<th>${c.trim()}</th>`).join('');
       const body = rows.slice(2).map(r => {
         const cells = r.split('|').filter(c => c.trim() !== '');
         if (cells.length === 0) return '';
         return `<tr>${cells.map(c => `<td>${c.trim()}</td>`).join('')}</tr>`;
       }).join('');
       
       return `<div class="overflow-x-auto my-3 rounded border border-border"><table class="w-full text-xs text-left"><thead><tr class="bg-secondary/50 border-b border-border">${head}</tr></thead><tbody class="divide-y divide-border">${body}</tbody></table></div>`;
  });

  // Headers
  html = html
      .replace(/^### (.*)$/gm, '<h5 class="text-xs font-semibold mt-3 mb-1 text-foreground">$1</h5>')
      .replace(/^## (.*)$/gm, '<h4 class="text-sm font-semibold mt-4 mb-2 text-foreground">$1</h4>')
      .replace(/^# (.*)$/gm, '<h3 class="text-base font-bold mt-4 mb-2 text-foreground">$1</h3>');

  // Bold & Italic
  html = html
      .replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*(.*?)\*\*/g, '<strong class="font-semibold">$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>');

  // Lists
  html = html
      .replace(/^- \[x\] (.*)$/gm, '<div class="flex items-start gap-2 my-1 opacity-80"><input type="checkbox" checked disabled class="mt-1 rounded accent-accent h-3 w-3" /><span class="line-through text-muted-foreground text-xs">$1</span></div>')
      .replace(/^- \[ \] (.*)$/gm, '<div class="flex items-start gap-2 my-1"><input type="checkbox" disabled class="mt-1 rounded h-3 w-3 border-input" /><span class="text-xs">$1</span></div>')
      .replace(/^- (.*)$/gm, '<li class="ml-4 list-disc my-0.5 text-xs">$1</li>')
      .replace(/^\d+\. (.*)$/gm, '<li class="ml-4 list-decimal my-0.5 text-xs">$1</li>');

  // Paragraphs
  html = html.replace(/^(?!<[a-z]|\[|\|)(.+)$/gm, '<p class="my-2 text-xs leading-relaxed text-foreground/90">$1</p>');
  
  return sanitizeHtmlFragment(html);
}

export function TaskPanel({
  taskId,
  title,
  status,
  priority,
  assignee,
  dueDate,
  labels,
  project,
  description = "",
  attachments = [],
  url,
  onOpenExternal
}: TaskPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [previewType, setPreviewType] = useState<"image" | "file">("image");

  const imageAttachments = attachments.filter((a) => a.type === "image");
  const fileAttachments = attachments.filter((a) => a.type === "file");

  const handleOpenLink = (linkUrl?: string) => {
    const safeDataUrl = sanitizeUrl(linkUrl || "", { allowDataDownloads: true });

    if (safeDataUrl?.startsWith("data:")) {
        const link = document.createElement('a');
        link.href = safeDataUrl;
        link.download = currentItem?.name || "download";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        return;
    }

    const safeUrl = sanitizeUrl(linkUrl || "");
    if (!safeUrl) {
        return;
    }

    if (onOpenExternal) {
        onOpenExternal(safeUrl);
    } else {
        window.open(safeUrl, "_blank", "noopener,noreferrer");
    }
  };

  const openImagePreview = (index: number) => {
    setPreviewType("image");
    setPreviewIndex(index);
    setPreviewOpen(true);
  };

  const openFilePreview = (index: number) => {
    setPreviewType("file");
    setPreviewIndex(index);
    setPreviewOpen(true);
  };

  const currentPreviewList = previewType === "image" ? imageAttachments : fileAttachments;
  const currentItem = currentPreviewList[previewIndex];

  const goToPrevious = () => {
    setPreviewIndex((prev) => (prev > 0 ? prev - 1 : currentPreviewList.length - 1));
  };

  const goToNext = () => {
    setPreviewIndex((prev) => (prev < currentPreviewList.length - 1 ? prev + 1 : 0));
  };

  return (
    <>
      <div className="border-b border-border bg-card/50">
        <Collapsible open={isOpen} onOpenChange={setIsOpen}>
          <div className="px-6 py-3">
            <div className="mx-auto max-w-4xl">
              {/* Task Header */}
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1">
                  <div className="mb-1 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => url && handleOpenLink(url)}
                      className={cn(
                        "flex items-center gap-1.5 text-sm font-medium text-accent hover:underline",
                        url ? "cursor-pointer" : "cursor-default"
                      )}
                      disabled={!url}
                    >
                      {taskId}
                      {url && <ExternalLink className="h-3 w-3" />}
                    </button>
                    <span className="text-muted-foreground">/</span>
                    <span className="text-sm text-muted-foreground">{project}</span>
                  </div>

                  <h2 className="text-base font-semibold text-foreground">{title}</h2>
                </div>

                <div className="flex items-center gap-2">
                  <Badge variant="secondary" className={statusColors[status]}>
                    {status === "in-progress"
                      ? "In Progress"
                      : status.charAt(0).toUpperCase() + status.slice(1)}
                  </Badge>

                  <CollapsibleTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                    >
                      {isOpen ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </Button>
                  </CollapsibleTrigger>
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                <div className="flex items-center gap-1">
                  <AlertCircle className={`h-3.5 w-3.5 ${priorityColors[priority]}`} />
                  <span className="text-muted-foreground">{priorityLabels[priority]}</span>
                </div>

                <div className="flex items-center gap-1">
                  <User className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="text-muted-foreground">{assignee}</span>
                </div>

                <div className="flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="text-muted-foreground">{dueDate}</span>
                </div>

                {attachments.length > 0 && (
                  <div className="flex items-center gap-1">
                    <Paperclip className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="text-muted-foreground">{attachments.length} attachments</span>
                  </div>
                )}

                <div className="h-3 w-px bg-border" />

                <div className="flex items-center gap-1">
                  <Tag className="h-3.5 w-3.5 text-muted-foreground" />
                  <div className="flex gap-1">
                    {labels.map((label) => (
                      <Badge
                        key={label}
                        variant="outline"
                        className="h-4 px-1.5 text-[10px] font-normal"
                      >
                        {label}
                      </Badge>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <CollapsibleContent>
            <div className="border-t border-border bg-muted/30 px-6 py-4">
              <div className="mx-auto max-w-4xl">
                {/* Description - Markdown Rendered */}
                <div className="mb-4">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Description
                  </h3>
                  <div 
                    className="task-description-content"
                    dangerouslySetInnerHTML={{ __html: formatMarkdown(description || "(No description)") }}
                  />
                </div>

                {/* Attachments */}
                {imageAttachments.length > 0 && (
                  <div className="mb-4">
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <ImageIcon className="mr-1 inline h-3.5 w-3.5" />
                      Images ({imageAttachments.length})
                    </h3>
                    <div className="flex flex-wrap gap-3">
                      {imageAttachments.map((attachment, index) => (
                        <button
                          key={index}
                          type="button"
                          onClick={() => openImagePreview(index)}
                          className="group relative overflow-hidden rounded-lg border border-border bg-card transition-all hover:border-accent hover:shadow-md focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-2"
                        >
                          <img
                            src={attachment.thumbnail || "/placeholder.svg"}
                            alt={attachment.name}
                            className="h-20 w-32 object-cover transition-transform group-hover:scale-105"
                            crossOrigin="anonymous"
                          />
                          <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                            <ZoomIn className="h-6 w-6 text-white" />
                          </div>
                          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-2">
                            <span className="block truncate text-[10px] text-white">
                              {attachment.name}
                            </span>
                            {attachment.size && (
                              <span className="text-[9px] text-white/70">{attachment.size}</span>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {fileAttachments.length > 0 && (
                  <div>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      <Paperclip className="mr-1 inline h-3.5 w-3.5" />
                      Files ({fileAttachments.length})
                    </h3>
                    <div className="flex flex-wrap gap-2">
                      {fileAttachments.map((attachment, index) => (
                        <button
                          key={index}
                          type="button"
                          onClick={() => openFilePreview(index)}
                          className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs transition-colors hover:border-accent hover:bg-accent/5 focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-2"
                        >
                          <Paperclip className="h-3.5 w-3.5 text-muted-foreground" />
                          <div className="text-left">
                            <span className="block text-foreground">{attachment.name}</span>
                            {attachment.size && (
                              <span className="text-[10px] text-muted-foreground">{attachment.size}</span>
                            )}
                          </div>
                          <ZoomIn className="ml-1 h-3.5 w-3.5 text-muted-foreground" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-4xl border-border bg-background p-0" showCloseButton={false}>
          <DialogTitle className="sr-only">
            {currentItem?.name || "Attachment Preview"}
          </DialogTitle>
          
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <div className="flex items-center gap-3">
              {previewType === "image" ? (
                <ImageIcon className="h-5 w-5 text-muted-foreground" />
              ) : (
                getFileIcon(currentItem?.name || "")
              )}
              <div>
                <h3 className="text-sm font-medium text-foreground">
                  {currentItem?.name}
                </h3>
                {currentItem?.size && (
                  <span className="text-xs text-muted-foreground">{currentItem.size}</span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 bg-transparent"
                onClick={() => handleOpenLink(currentItem?.url)}
              >
                <Download className="h-3.5 w-3.5" />
                Download
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                onClick={() => setPreviewOpen(false)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="relative flex items-center justify-center bg-muted/30 p-4" style={{ minHeight: "400px" }}>
            {currentPreviewList.length > 1 && (
              <>
                <Button
                  variant="secondary"
                  size="icon"
                  className="absolute left-4 z-10 h-10 w-10 rounded-full shadow-lg"
                  onClick={goToPrevious}
                >
                  <ChevronLeft className="h-5 w-5" />
                </Button>
                <Button
                  variant="secondary"
                  size="icon"
                  className="absolute right-4 z-10 h-10 w-10 rounded-full shadow-lg"
                  onClick={goToNext}
                >
                  <ChevronRight className="h-5 w-5" />
                </Button>
              </>
            )}

            {previewType === "image" && currentItem ? (
              <img
                src={currentItem.url || "/placeholder.svg"}
                alt={currentItem.name}
                className="max-h-[60vh] max-w-full rounded-lg object-contain shadow-lg"
                crossOrigin="anonymous"
              />
            ) : (
              <div className="flex flex-col items-center gap-4 rounded-lg border border-border bg-card p-8 shadow-sm">
                {getFileIcon(currentItem?.name || "")}
                <div className="text-center">
                  <p className="font-medium text-foreground">{currentItem?.name}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {currentItem?.fileType || "Document"} - {currentItem?.size}
                  </p>
                </div>
                <Button
                  variant="default"
                  className="mt-2 gap-2"
                  onClick={() => handleOpenLink(currentItem?.url)}
                >
                  <ExternalLink className="h-4 w-4" />
                  Open File
                </Button>
              </div>
            )}
          </div>

          {currentPreviewList.length > 1 && (
            <div className="flex items-center justify-center gap-2 border-t border-border bg-card p-3">
              {currentPreviewList.map((item, index) => (
                <button
                  key={index}
                  type="button"
                  onClick={() => setPreviewIndex(index)}
                  className={`relative overflow-hidden rounded-md border-2 transition-all ${
                    index === previewIndex
                      ? "border-accent"
                      : "border-transparent opacity-60 hover:opacity-100"
                  }`}
                >
                  {item.type === "image" ? (
                    <img
                      src={item.thumbnail || item.url}
                      alt={item.name}
                      className="h-12 w-16 object-cover"
                      crossOrigin="anonymous"
                    />
                  ) : (
                    <div className="flex h-12 w-16 items-center justify-center bg-muted">
                      {getFileIcon(item.name)}
                    </div>
                  )}
                </button>
              ))}
            </div>
          )}

          <div className="absolute bottom-20 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-3 py-1 text-xs text-white">
            {previewIndex + 1} / {currentPreviewList.length}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

