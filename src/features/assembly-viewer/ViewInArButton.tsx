import { useEffect, useRef, useState } from "react";
import type { OcctReadResult } from "occt-import-js";
import { Button } from "@/components/ui/button";
import { exportArModel, meshesFromOcct } from "./export-ar-model";
import { loadCadArModelViewer } from "./model-viewer-loader";

export const CAD_AR_UNAVAILABLE = "AR needs Safari on iPhone or iPad, or Chrome on an Android phone with Google Play Services for AR. A VR headset that supports WebXR can also open this view. The 3D view works on this device.";
export const CAD_AR_SAFARI = "AR may not open inside an installed app on iPhone. Open this page in Safari to view it in AR.";

type Status = "preparing" | "ready" | "failed" | "unsupported" | "safari" | "empty";

type ModelViewerHost = HTMLElement & {
  src: string;
  canActivateAR: boolean;
  activateAR: () => Promise<void>;
};

type ArFiles = { glb: File; usdz: File };

export type ArDeviceHint = {
  userAgent: string;
  maxTouchPoints?: number;
  standalone?: boolean;
};

type Props = {
  result: OcctReadResult;
  hidden: number[];
  name: string;
  device?: ArDeviceHint;
};

export function ViewInArButton({ result, hidden, name, device }: Readonly<Props>) {
  const [status, setStatus] = useState<Status>("preparing");
  const files = useRef<ArFiles | null>(null);
  const objectUrls = useRef<string[]>([]);
  const host = useRef<ModelViewerHost | null>(null);

  useEffect(() => {
    let cancelled = false;
    files.current = null;
    if (meshesFromOcct(result, hidden).length === 0) {
      setStatus("empty");
      return () => {
        cancelled = true;
        clearHost(host, objectUrls);
      };
    }
    setStatus("preparing");
    void prepareArFiles(result, hidden, name).then((prepared) => {
      if (cancelled)
        return;
      files.current = prepared;
      setStatus("ready");
    }).catch(() => {
      if (!cancelled)
        setStatus("failed");
    });
    return () => {
      cancelled = true;
      clearHost(host, objectUrls);
    };
  }, [result, hidden, name]);

  const retry = () => {
    files.current = null;
    if (meshesFromOcct(result, hidden).length === 0) {
      setStatus("empty");
      return;
    }
    setStatus("preparing");
    void prepareArFiles(result, hidden, name).then((prepared) => {
      files.current = prepared;
      setStatus("ready");
    }).catch(() => setStatus("failed"));
  };

  const onViewInAr = () => {
    const current = deviceStatus(device ?? {});
    if (current === "unsupported") {
      setStatus("unsupported");
      return;
    }
    if (current === "safari") {
      setStatus("safari");
      return;
    }
    if (!files.current) {
      setStatus("failed");
      return;
    }
    setStatus("ready");
    void launchAr(files.current, name, host, objectUrls).catch(() => setStatus("failed"));
  };

  if (status === "empty")
    return null;
  if (status === "preparing")
    return <p className="px-2 text-sm" role="status">Preparing AR view</p>;
  if (status === "failed")
    return <div className="flex items-center gap-2 text-sm"><p>AR view could not open.</p><Button variant="ghost" size="sm" onClick={retry}>Try again</Button></div>;

  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" onClick={onViewInAr}>View in AR</Button>
      {status === "unsupported" && <p className="max-w-xs text-xs text-muted-foreground">{CAD_AR_UNAVAILABLE}</p>}
      {status === "safari" && <p className="max-w-xs text-xs text-muted-foreground">{CAD_AR_SAFARI}</p>}
    </div>
  );
}

export function deviceStatus(input: {
  userAgent?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
} = {}): "ready" | "unsupported" | "safari" {
  if (typeof navigator === "undefined" && input.userAgent === undefined)
    return "unsupported";
  const userAgent = input.userAgent ?? (typeof navigator === "undefined" ? "" : navigator.userAgent);
  const maxTouchPoints = input.maxTouchPoints ?? (typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints);
  const standalone = input.standalone ?? (typeof navigator !== "undefined" && (navigator as Navigator & { standalone?: boolean }).standalone === true);
  const ios = /iPad|iPhone|iPod/i.test(userAgent)
    || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
  if (ios && standalone)
    return "safari";
  if (ios || /Android/i.test(userAgent))
    return "ready";
  return "unsupported";
}

export function fileBaseName(name: string): string {
  const base = name.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "model";
  return base.slice(0, 80);
}

async function prepareArFiles(result: OcctReadResult, hidden: number[], name: string): Promise<ArFiles> {
  const exported = await exportArModel(meshesFromOcct(result, hidden));
  const base = fileBaseName(name);
  return {
    glb: new File([exported.glb], `${base}.glb`, { type: "model/gltf-binary" }),
    usdz: new File([exported.usdz], `${base}.usdz`, { type: "model/vnd.usdz+zip" }),
  };
}

async function launchAr(
  files: ArFiles,
  name: string,
  hostRef: { current: ModelViewerHost | null },
  urlsRef: { current: string[] },
) {
  await loadCadArModelViewer();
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
  await waitForViewerLoad(element);
  if (!element.canActivateAR)
    throw new Error("AR is not available on this device.");
  await element.activateAR();
}

function waitForViewerLoad(element: HTMLElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error("AR model timed out")), 20000);
    const onLoad = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    const onError = () => {
      window.clearTimeout(timeout);
      reject(new Error("AR model failed to load"));
    };
    element.addEventListener("load", onLoad, { once: true });
    element.addEventListener("error", onError, { once: true });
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
