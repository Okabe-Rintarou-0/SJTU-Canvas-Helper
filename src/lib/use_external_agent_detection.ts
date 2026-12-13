import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ExternalAgentProvider } from "./external_agents";

type Probe = { version: string | null; protocolVersion: number | null; error: string | null };

export function useExternalAgentDetection(active = true) {
  const scope = useRef<AbortController | null>(null);
  const [scan, setScan] = useState(0);
  const [installed, setInstalled] = useState<ExternalAgentProvider[]>();
  const [scanError, setScanError] = useState(false);
  const [probes, setProbes] = useState<Partial<Record<ExternalAgentProvider, Probe | "pending">>>({});

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    scope.current = controller;
    setInstalled(undefined);
    setScanError(false);
    setProbes({});
    void invoke<ExternalAgentProvider[]>("list_external_agents").then(
      (result) => { if (!controller.signal.aborted) setInstalled(result); },
      () => { if (!controller.signal.aborted) { setInstalled([]); setScanError(true); } },
    );
    return () => controller.abort();
  }, [active, scan]);

  const probe = async (provider: ExternalAgentProvider) => {
    const signal = scope.current?.signal;
    if (!signal || signal.aborted) return false;
    setProbes((previous) => ({ ...previous, [provider]: "pending" }));
    let result: Probe;
    try {
      result = await invoke<Probe>("probe_external_agent", { provider });
    } catch (error) {
      result = { version: null, protocolVersion: null, error: String(error) };
    }
    if (signal.aborted) return false;
    setProbes((previous) => ({ ...previous, [provider]: result }));
    return !result.error;
  };

  return {
    installed, scanError, probes, probe,
    checking: Object.values(probes).includes("pending"),
    rescan: () => setScan((previous) => previous + 1),
  };
}
