"use client";

import { useState, useCallback } from "react";
import {
  Bold,
  Italic,
  Underline,
  List,
  ListOrdered,
  Quote,
  Code,
  Link2,
  ImageIcon,
  Heading1,
  Heading2,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Sparkles,
  FileText,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { CitationBadge } from "@/components/citation-badge";
import { AIInlineMenu } from "@/components/ai-inline-menu";

interface EditorPanelProps {
  isChatOpen: boolean;
}

const toolbarItems = [
  { icon: Heading1, label: "Heading 1", action: "h1" },
  { icon: Heading2, label: "Heading 2", action: "h2" },
  { type: "separator" },
  { icon: Bold, label: "Bold (⌘B)", action: "bold" },
  { icon: Italic, label: "Italic (⌘I)", action: "italic" },
  { icon: Underline, label: "Underline (⌘U)", action: "underline" },
  { type: "separator" },
  { icon: List, label: "Bullet List", action: "bullet" },
  { icon: ListOrdered, label: "Numbered List", action: "numbered" },
  { icon: Quote, label: "Quote", action: "quote" },
  { icon: Code, label: "Code Block", action: "code" },
  { type: "separator" },
  { icon: AlignLeft, label: "Align Left", action: "left" },
  { icon: AlignCenter, label: "Align Center", action: "center" },
  { icon: AlignRight, label: "Align Right", action: "right" },
  { type: "separator" },
  { icon: Link2, label: "Insert Link", action: "link" },
  { icon: ImageIcon, label: "Insert Image", action: "image" },
  { icon: FileText, label: "Insert Citation", action: "citation" },
];

export function EditorPanel({ isChatOpen }: EditorPanelProps) {
  const [selectedText, setSelectedText] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const [activeTools, setActiveTools] = useState<string[]>([]);

  const handleTextSelect = useCallback(() => {
    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) {
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      setSelectedText({
        text: selection.toString(),
        x: rect.left + rect.width / 2,
        y: rect.top - 10,
      });
    } else {
      setSelectedText(null);
    }
  }, []);

  const toggleTool = (action: string) => {
    setActiveTools((prev) =>
      prev.includes(action)
        ? prev.filter((a) => a !== action)
        : [...prev, action]
    );
  };

  return (
    <TooltipProvider delayDuration={0}>
      <div
        className={cn(
          "flex flex-1 flex-col overflow-hidden transition-all duration-300",
          isChatOpen ? "mr-0" : "mr-0"
        )}
      >
        {/* Toolbar */}
        <div className="flex items-center gap-1 border-b border-border bg-card px-4 py-2">
          {toolbarItems.map((item, index) =>
            item.type === "separator" ? (
              <div
                key={`sep-${index}`}
                className="mx-1 h-6 w-px bg-border"
              />
            ) : (
              <Tooltip key={item.action}>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn(
                      "h-8 w-8 text-muted-foreground hover:text-foreground",
                      activeTools.includes(item.action!) &&
                        "bg-accent text-accent-foreground"
                    )}
                    onClick={() => toggleTool(item.action!)}
                  >
                    {item.icon && <item.icon className="h-4 w-4" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{item.label}</TooltipContent>
              </Tooltip>
            )
          )}

          <div className="flex-1" />

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="gap-2 border-accent bg-accent/10 text-accent hover:bg-accent/20"
              >
                <Sparkles className="h-4 w-4" />
                <span className="hidden md:inline">AI Improve</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Improve writing with AI</TooltipContent>
          </Tooltip>
        </div>

        {/* Editor Content */}
        <div className="flex-1 overflow-y-auto bg-background">
          <div className="mx-auto max-w-4xl px-8 py-12 md:px-16">
            {/* Document Content */}
            <div
              className="prose prose-invert max-w-none focus:outline-none"
              onMouseUp={handleTextSelect}
              role="textbox"
              tabIndex={0}
              aria-label="Document editor"
            >
              <h1 className="mb-2 text-3xl font-bold tracking-tight text-foreground md:text-4xl">
                Climate Change Impact Analysis: A Comprehensive Study of Global
                Temperature Patterns
              </h1>

              <p className="mb-8 text-sm text-muted-foreground">
                Dr. Sarah Chen, Ph.D. • Stanford University • Environmental
                Science Department
              </p>

              <h2 className="mb-4 mt-12 text-xl font-semibold text-foreground">
                Abstract
              </h2>

              <p className="mb-6 leading-relaxed text-muted-foreground">
                This paper examines the multifaceted impacts of climate change
                on global ecosystems, with particular attention to temperature
                variations observed over the past century. Our analysis
                integrates data from satellite observations, ground-based
                measurements, and paleoclimate reconstructions to provide a
                comprehensive assessment of current trends.
                <CitationBadge id="1" author="IPCC" year="2024" />
              </p>

              <h2 className="mb-4 mt-12 text-xl font-semibold text-foreground">
                1. Introduction
              </h2>

              <p className="mb-6 leading-relaxed text-muted-foreground">
                The Earth&apos;s climate system has undergone significant
                changes since the industrial revolution, with atmospheric carbon
                dioxide concentrations rising from approximately 280 ppm to over
                420 ppm in 2024.
                <CitationBadge id="2" author="Keeling et al." year="2023" />
                These unprecedented changes have prompted extensive research
                into the mechanisms driving global warming and its cascading
                effects on natural and human systems.
              </p>

              <p className="mb-6 leading-relaxed text-muted-foreground">
                Understanding the complexity of climate dynamics requires a
                multidisciplinary approach, combining atmospheric physics,
                oceanography, ecology, and socioeconomic analysis.
                <CitationBadge id="3" author="Hansen et al." year="2022" />
              </p>

              <h2 className="mb-4 mt-12 text-xl font-semibold text-foreground">
                2. Methodology
              </h2>

              <p className="mb-6 leading-relaxed text-muted-foreground">
                Our research methodology employs a mixed-methods approach,
                combining quantitative analysis of climate data with qualitative
                assessment of ecosystem impacts. We utilized machine learning
                algorithms to identify patterns in historical temperature
                records spanning 150 years.
                <CitationBadge id="4" author="Smith & Johnson" year="2023" />
              </p>

              <h3 className="mb-3 mt-8 text-lg font-medium text-foreground">
                2.1 Data Sources
              </h3>

              <p className="mb-6 leading-relaxed text-muted-foreground">
                Primary data sources include NASA&apos;s GISTEMP dataset, NOAA
                Global Historical Climatology Network, and the Copernicus
                Climate Change Service. Satellite-derived sea surface
                temperatures provided additional validation for our analysis.
              </p>

              <div className="my-8 rounded-lg border border-border bg-card p-6">
                <h4 className="mb-4 text-sm font-medium text-foreground">
                  Table 1: Temperature Anomaly Summary (1970-2024)
                </h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border">
                        <th className="py-2 text-left font-medium text-muted-foreground">
                          Period
                        </th>
                        <th className="py-2 text-left font-medium text-muted-foreground">
                          Avg Anomaly (°C)
                        </th>
                        <th className="py-2 text-left font-medium text-muted-foreground">
                          Trend
                        </th>
                      </tr>
                    </thead>
                    <tbody className="text-muted-foreground">
                      <tr className="border-b border-border/50">
                        <td className="py-2">1970-1990</td>
                        <td className="py-2">+0.12</td>
                        <td className="py-2 text-chart-2">↗ +0.15/decade</td>
                      </tr>
                      <tr className="border-b border-border/50">
                        <td className="py-2">1990-2010</td>
                        <td className="py-2">+0.42</td>
                        <td className="py-2 text-chart-4">↗ +0.22/decade</td>
                      </tr>
                      <tr>
                        <td className="py-2">2010-2024</td>
                        <td className="py-2">+0.89</td>
                        <td className="py-2 text-chart-5">↗ +0.34/decade</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <h2 className="mb-4 mt-12 text-xl font-semibold text-foreground">
                3. Results
              </h2>

              <p className="mb-6 leading-relaxed text-muted-foreground">
                Our analysis reveals a statistically significant acceleration in
                global warming rates, particularly pronounced in the Arctic
                region where temperatures have increased at nearly three times
                the global average.
                <CitationBadge id="5" author="Arctic Council" year="2024" />
              </p>
            </div>
          </div>
        </div>

        {/* AI Inline Menu - appears on text selection */}
        {selectedText && (
          <AIInlineMenu
            x={selectedText.x}
            y={selectedText.y}
            selectedText={selectedText.text}
            onClose={() => setSelectedText(null)}
          />
        )}
      </div>
    </TooltipProvider>
  );
}

