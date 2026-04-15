"use client";

import { TaiApp } from "@/components/tai/tai-app";
import { useTaiBridge } from "@/components/tai/use-tai-bridge";

export default function TaiPage() {
  const bridge = useTaiBridge();
  return <TaiApp bridge={bridge} />;
}


