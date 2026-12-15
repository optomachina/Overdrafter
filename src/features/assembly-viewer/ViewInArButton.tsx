import { useEffect, useMemo, useRef, useState } from "react";
import type { OcctReadResult } from "occt-import-js";
import { Button } from "@/components/ui/button";
import { exportArModel, meshesFromOcct, type ArMesh } from "./export-ar-model";
import { loadCadArModelViewer } from "./model-viewer-loader";
import { CAD_AR_SAFARI, CAD_AR_UNAVAILABLE, deviceStatus, fileBaseName, type ArDeviceHint } from "./view-in-ar-helpers";

type Status = "idle" | "preparing" | "ready" | "launching" | "launch-failed" | "failed" | "unsupported" | "safari";

type ModelViewerHost = HTMLElement & {
  src: string;
  canActivateAR: boolean;
  activateAR: () => Promise<void>;
};

type ArFiles = { glb: File; usdz: File };

type Props = {
  result: OcctReadResult;
  hidden: number[];
  name: string;
  device?: ArDeviceHint;
};

export function ViewInArButton({ result, hidden, name, device }: Readonly<Props>) {
  const [status, setStatus] = useState<Status>("idle");
  const objectUrls = useRef<string[]>([]);
  const host = useRef<ModelViewerHost | null>(null);
  const generation = useRef(0);
  const cancellation = useRef<AbortController | null>(null);
  const hiddenKey = [...new Set(hidden)].sort((a, b) => a - b).join(",");
  const meshes = useMemo(() => meshesFromOcct(result, hiddenKey ? hiddenKey.split(",").map(Number) : []), [result, hiddenKey]);

  useEffect(() => {
    const controller = new AbortController();
    cancellation.current = controller;
    setStatus((previous) => previous === "unsupported" || previous === "safari" ? previous : "idle");
    return () => {
      generation.current += 1;
      controller.abort();
      clearHost(host, objectUrls);
    };
  }, [meshes, name]);

  const onViewInAr = async () => {
    if (status === "preparing" || status === "launching")
      return;
    const current = deviceStatus(device ?? {});
    if (current === "unsupported") {
      setStatus("unsupported");
      return;
    }
    if (current === "safari") {
      setStatus("safari");
      return;
    }
    const controller = cancellation.current;
    if (!controller)
      return;
    const id = generation.current;
    if (host.current) {
      setStatus("launching");
      try {
        // Invoke before any await so Quick Look/WebXR keep this click's user gesture.
        await host.current.activateAR();
        if (id === generation.current)
          setStatus("idle");
      } catch {
        if (id === generation.current)
          setStatus("launch-failed");
      }
      return;
    }
    try {
      setStatus("preparing");
      const prepared = await prepareArFiles(meshes, name);
      if (id !== generation.current)
        return;
      await prepareArViewer(prepared, name, host, objectUrls, () => id !== generation.current, controller.signal);
      if (id === generation.current)
        setStatus("ready");
    } catch {
      if (id === generation.current) {
        clearHost(host, objectUrls);
        setStatus("failed");
      }
    }
  };

  if (meshes.length === 0)
    return null;
  if (status === "failed")
    return <div className="flex items-center gap-2 text-sm"><p>AR view could not open.</p><Button variant="ghost" size="sm" onClick={onViewInAr}>Try again</Button></div>;
  if (status === "launch-failed")
    return <div className="flex items-center gap-2 text-sm"><p role="status">Couldn't open AR. Tap to try again.</p><Button variant="ghost" size="sm" onClick={onViewInAr}>Try again</Button></div>;

  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" onClick={onViewInAr} disabled={status === "preparing" || status === "launching"}>
        {status === "preparing" ? "Preparing AR…" : status === "ready" ? "Ready, tap to open" : status === "launching" ? "Opening AR…" : "View in AR"}
      </Button>
      <output aria-live="polite" className="text-sm">
        {status === "preparing" ? "Preparing AR view" : status === "ready" ? "AR view ready. Tap to open." : ""}
      </output>
      {status === "unsupported" && <p className="max-w-xs text-xs text-muted-foreground">{CAD_AR_UNAVAILABLE}</p>}
      {status === "safari" && <p className="max-w-xs text-xs text-muted-foreground">{CAD_AR_SAFARI}</p>}
    </div>
  );
}

async function prepareArFiles(meshes: ArMesh[], name: string): Promise<ArFiles> {
  const exported = await exportArModel(meshes);
  const base = fileBaseName(name);
  return {
    glb: new File([exported.glb], `${base}.glb`, { type: "model/gltf-binary" }),
    usdz: new File([exported.usdz], `${base}.usdz`, { type: "model/vnd.usdz+zip" }),
  };
}

async function prepareArViewer(
  files: ArFiles,
  name: string,
  hostRef: { current: ModelViewerHost | null },
  urlsRef: { current: string[] },
  isCancelled: () => boolean,
  signal: AbortSignal,
) {
  await loadCadArModelViewer();
  if (isCancelled())
    return;
  clearHost(hostRef, urlsRef);
  const glbUrl = URL.createObjectURL(files.glb);
  const usdzUrl = URL.createObjectURL(files.usdz);
  urlsRef.current = [glbUrl, usdzUrl];
  const element = document.createElement("model-viewer") as ModelViewerHost;
  element.setAttribute("src", glbUrl);
  element.setAttribute("ios-src", usdzUrl);
  element.setAttribute("ar", "");
  element.setAttribute("ar-modes", "webxr quick-look");
  element.setAttribute("ar-scale", "fixed");
  element.setAttribute("ar-placement", "floor");
  element.setAttribute("alt", name);
  element.style.position = "fixed";
  element.style.width = "1px";
  element.style.height = "1px";
  element.style.opacity = "0";
  element.style.pointerEvents = "none";
  document.body.appendChild(element);
  hostRef.current = element;
  await waitForViewerLoad(element, signal);
  if (isCancelled())
    return;
  if (!element.canActivateAR)
    throw new Error("AR is not available on this device.");
}

function waitForViewerLoad(element: HTMLElement, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      window.clearTimeout(timeout);
      element.removeEventListener("load", onLoad);
      element.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const onLoad = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("AR model failed to load"));
    };
    const onAbort = () => {
      cleanup();
      reject(new Error("AR model cancelled"));
    };
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error("AR model timed out"));
    }, 20000);
    element.addEventListener("load", onLoad, { once: true });
    element.addEventListener("error", onError, { once: true });
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted)
      onAbort();
  });
}

function clearHost(
  hostRef: { current: ModelViewerHost | null },
  urlsRef: { current: string[] },
) {
  hostRef.current?.remove();
  hostRef.current = null;
  for (const url of urlsRef.current)
    URL.revokeObjectURL(url);
  urlsRef.current = [];
}
