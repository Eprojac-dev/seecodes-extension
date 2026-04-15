"use client";

import { useState, useRef, useEffect } from "react";
import {
  X,
  Send,
  Sparkles,
  BookOpen,
  FileText,
  Lightbulb,
  RefreshCw,
  Copy,
  ThumbsUp,
  ThumbsDown,
  ChevronDown,
  Paperclip,
  Mic,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ChatPanelProps {
  onClose: () => void;
}

interface Message {
  id: string;
  type: "user" | "assistant";
  content: string;
  timestamp: Date;
  sources?: { title: string; authors: string; year: string }[];
}

const suggestions = [
  { icon: Lightbulb, label: "Suggest improvements", color: "text-chart-4" },
  { icon: BookOpen, label: "Find sources", color: "text-chart-2" },
  { icon: FileText, label: "Summarize section", color: "text-accent" },
  { icon: RefreshCw, label: "Rewrite paragraph", color: "text-chart-3" },
];

const initialMessages: Message[] = [
  {
    id: "1",
    type: "assistant",
    content:
      "Hello! I'm your AI research assistant. I can help you find sources, improve your writing, analyze data, and more. What would you like to work on today?",
    timestamp: new Date(Date.now() - 60000),
  },
];

export function ChatPanel({ onClose }: ChatPanelProps) {
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [input, setInput] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const handleSend = async () => {
    if (!input.trim()) return;

    const userMessage: Message = {
      id: Date.now().toString(),
      type: "user",
      content: input,
      timestamp: new Date(),
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setIsTyping(true);

    // Simulate AI response
    setTimeout(() => {
      const assistantMessage: Message = {
        id: (Date.now() + 1).toString(),
        type: "assistant",
        content:
          "Based on your research on climate change impacts, I've analyzed your methodology section and have a few suggestions:\n\n1. **Statistical Rigor**: Consider adding confidence intervals to your temperature anomaly data. This would strengthen your analysis significantly.\n\n2. **Additional Sources**: I found 3 highly relevant papers from 2024 that cite similar methodologies:\n\n3. **Writing Enhancement**: The transition between sections 2.1 and 2.2 could be smoother. Would you like me to suggest alternative phrasing?",
        timestamp: new Date(),
        sources: [
          {
            title: "Global Temperature Patterns in the Anthropocene",
            authors: "Williams, Chen, & Park",
            year: "2024",
          },
          {
            title: "Machine Learning Applications in Climate Science",
            authors: "Rodriguez et al.",
            year: "2024",
          },
          {
            title: "Arctic Amplification: New Evidence",
            authors: "Nordström & Liu",
            year: "2024",
          },
        ],
      };
      setMessages((prev) => [...prev, assistantMessage]);
      setIsTyping(false);
    }, 2000);
  };

  const handleSuggestionClick = (label: string) => {
    setInput(label);
  };

  return (
    <div className="flex w-96 flex-col border-l border-border bg-card">
      {/* Header */}
      <div className="flex h-14 items-center justify-between border-b border-border px-4">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-accent">
            <Sparkles className="h-4 w-4 text-accent-foreground" />
          </div>
          <div>
            <h2 className="text-sm font-medium text-foreground">AI Assistant</h2>
            <p className="text-xs text-muted-foreground">Research Mode</p>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClose}
          className="h-8 w-8 text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* Model Selector */}
      <div className="border-b border-border p-3">
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-between text-sm bg-transparent"
        >
          <span className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            GPT-4 Research
          </span>
          <ChevronDown className="h-4 w-4 text-muted-foreground" />
        </Button>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="space-y-4">
          {messages.map((message) => (
            <div
              key={message.id}
              className={cn(
                "flex gap-3",
                message.type === "user" && "flex-row-reverse"
              )}
            >
              {message.type === "assistant" && (
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent">
                  <Sparkles className="h-4 w-4 text-accent-foreground" />
                </div>
              )}
              <div
                className={cn(
                  "flex max-w-[85%] flex-col gap-2 rounded-xl px-4 py-3",
                  message.type === "user"
                    ? "bg-accent text-accent-foreground"
                    : "bg-secondary text-secondary-foreground"
                )}
              >
                <p className="whitespace-pre-wrap text-sm leading-relaxed">
                  {message.content}
                </p>

                {message.sources && (
                  <div className="mt-2 space-y-2 border-t border-border/50 pt-2">
                    <p className="text-xs font-medium text-muted-foreground">
                      Suggested Sources:
                    </p>
                    {message.sources.map((source, idx) => (
                      <div
                        key={idx}
                        className="rounded-md bg-background/50 p-2 text-xs"
                      >
                        <p className="font-medium text-foreground">
                          {source.title}
                        </p>
                        <p className="text-muted-foreground">
                          {source.authors} ({source.year})
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {message.type === "assistant" && (
                  <div className="flex items-center gap-1 pt-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted-foreground hover:text-foreground"
                    >
                      <Copy className="h-3 w-3" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted-foreground hover:text-foreground"
                    >
                      <ThumbsUp className="h-3 w-3" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted-foreground hover:text-foreground"
                    >
                      <ThumbsDown className="h-3 w-3" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted-foreground hover:text-foreground"
                    >
                      <RefreshCw className="h-3 w-3" />
                    </Button>
                  </div>
                )}
              </div>
            </div>
          ))}

          {isTyping && (
            <div className="flex gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent">
                <Sparkles className="h-4 w-4 text-accent-foreground" />
              </div>
              <div className="flex items-center gap-1 rounded-xl bg-secondary px-4 py-3">
                <span className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.3s]" />
                <span className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.15s]" />
                <span className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground" />
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* Quick Suggestions */}
      <div className="border-t border-border p-3">
        <div className="mb-3 flex flex-wrap gap-2">
          {suggestions.map((suggestion) => (
            <button
              type="button"
              key={suggestion.label}
              onClick={() => handleSuggestionClick(suggestion.label)}
              className="flex items-center gap-1.5 rounded-full border border-border bg-secondary px-3 py-1.5 text-xs text-secondary-foreground transition-colors hover:border-accent hover:bg-accent/10"
            >
              <suggestion.icon className={cn("h-3 w-3", suggestion.color)} />
              {suggestion.label}
            </button>
          ))}
        </div>

        {/* Input */}
        <div className="flex items-end gap-2 rounded-xl border border-border bg-input p-2">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <Paperclip className="h-4 w-4" />
          </Button>
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Ask about your research..."
            className="max-h-32 min-h-[40px] flex-1 resize-none bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            rows={1}
          />
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <Mic className="h-4 w-4" />
          </Button>
          <Button
            size="icon"
            onClick={handleSend}
            disabled={!input.trim()}
            className="h-8 w-8 shrink-0 bg-accent text-accent-foreground hover:bg-accent/80 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}

