"use client";

import { useState } from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { ExternalLink, Copy, Check } from "lucide-react";

interface CitationBadgeProps {
  id: string;
  author: string;
  year: string;
}

const citationDetails: Record<
  string,
  {
    title: string;
    authors: string;
    journal: string;
    doi: string;
    abstract: string;
  }
> = {
  "1": {
    title: "Climate Change 2024: Synthesis Report",
    authors:
      "Intergovernmental Panel on Climate Change (IPCC)",
    journal: "IPCC Assessment Reports",
    doi: "10.1017/9781009157926",
    abstract:
      "This Synthesis Report integrates the findings of the three Working Groups of the IPCC Sixth Assessment Report. It addresses the state of knowledge about climate change, its widespread impacts and risks, and climate change mitigation and adaptation.",
  },
  "2": {
    title: "Atmospheric CO2 concentrations: Updated measurements and trends",
    authors: "Keeling, C.D., Piper, S.C., & Bacastow, R.B.",
    journal: "Nature Climate Change",
    doi: "10.1038/s41558-023-01742-4",
    abstract:
      "Continuous measurements of atmospheric CO2 at Mauna Loa Observatory since 1958 provide the most complete record of changes in atmospheric CO2 concentrations. This paper presents updated measurements through 2023.",
  },
  "3": {
    title: "Climate forcing and response: A comparative analysis",
    authors: "Hansen, J., Sato, M., & Ruedy, R.",
    journal: "Science",
    doi: "10.1126/science.abc1234",
    abstract:
      "We analyze observed global temperature change and compare it with expected warming based on measured changes in atmospheric composition and historical changes in solar irradiance.",
  },
  "4": {
    title:
      "Machine learning approaches to climate pattern recognition",
    authors: "Smith, A.B. & Johnson, C.D.",
    journal: "Journal of Climate",
    doi: "10.1175/JCLI-D-22-0567.1",
    abstract:
      "This study demonstrates the application of deep learning techniques to identify and classify climate patterns in historical temperature datasets spanning 150 years.",
  },
  "5": {
    title: "Arctic Climate Change Update 2024",
    authors: "Arctic Council Working Group",
    journal: "Arctic Monitoring and Assessment Programme",
    doi: "10.25607/OBP-1234",
    abstract:
      "The Arctic continues to warm at nearly three times the global average rate. This report documents the observed changes and projects future conditions under various emission scenarios.",
  },
};

export function CitationBadge({ id, author, year }: CitationBadgeProps) {
  const [copied, setCopied] = useState(false);
  const details = citationDetails[id];

  const handleCopy = () => {
    if (details) {
      navigator.clipboard.writeText(
        `${details.authors} (${year}). ${details.title}. ${details.journal}. DOI: ${details.doi}`
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="mx-1 inline-flex cursor-pointer items-center rounded bg-accent/20 px-1.5 py-0.5 text-xs font-medium text-accent transition-colors hover:bg-accent/30"
        >
          [{author}, {year}]
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-96 border-border bg-popover p-0"
        align="start"
      >
        {details && (
          <div className="flex flex-col">
            <div className="border-b border-border p-4">
              <h4 className="mb-2 text-sm font-semibold text-popover-foreground">
                {details.title}
              </h4>
              <p className="mb-1 text-xs text-muted-foreground">
                {details.authors}
              </p>
              <p className="text-xs text-muted-foreground">
                {details.journal} • {year}
              </p>
            </div>
            <div className="border-b border-border p-4">
              <p className="text-xs leading-relaxed text-muted-foreground">
                {details.abstract}
              </p>
            </div>
            <div className="flex items-center gap-2 p-3">
              <Button
                variant="outline"
                size="sm"
                className="flex-1 gap-1.5 text-xs bg-transparent"
                onClick={handleCopy}
              >
                {copied ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {copied ? "Copied!" : "Copy Citation"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="flex-1 gap-1.5 text-xs bg-transparent"
                asChild
              >
                <a
                  href={`https://doi.org/${details.doi}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLink className="h-3 w-3" />
                  View Source
                </a>
              </Button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

