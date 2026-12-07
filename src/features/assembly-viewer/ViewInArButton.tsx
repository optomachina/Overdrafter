import { useCallback, useEffect, useRef, useState } from "react";
import type { OcctReadResult } from "occt-import-js";
import { Button } from "@/components/ui/button";
import { exportArModel, meshesFromOcct } from "./export-ar-model";
import { loadCadArModelViewer } from "./model-viewer-loader";
import { CAD_AR_SAFARI, CAD_AR_UNAVAILABLE, deviceStatus, fileBaseName, type ArDeviceHint } from "./view-in-ar-helpers";

type Status = "preparing" | "ready" | "launching" | "failed" | "unsupported" | "safari" | "empty";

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
  const [status, setStatus] = useState<Status>("preparing");
  const files = useRef<ArFiles | null>(null);
  const objectUrls = useRef<string[]>([]);
  const host = useRef<ModelViewerHost | null>(null);
  const generation = useRef(0);

  const prepare = useCallback(() => {
    const id = ++generation.current;
    files.current = null;
    if (meshesFromOcct(result, hidden).length === 0) {
      setStatus("empty");
      return;
    }
    setStatus("preparing");
    void prepareArFiles(result, hidden, name).then((prepared) => {
      if (id !== generation.current)
        return;
      files.current = prepared;
      setStatus("ready");
    }).catch(() => {
      if (id === generation.current)
        setStatus("failed");
    });
  }, [result, hidden, name]);

  useEffect(() => {
    prepare();
    return () => {
      generation.current += 1;
      clearHost(host, objectUrls);
    };
  }, [prepare]);

  const onViewInAr = () => {
    if (status === "launching")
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
    if (!files.current) {
      setStatus("failed");
      return;
    }
    const id = generation.current;
    setStatus("launching");
    void launchAr(files.current, name, host, objectUrls, () => id !== generation.current).then(() => {
      if (id === generation.current)
        setStatus("ready");
    }).catch(() => {
      if (id === generation.current)
        setStatus("failed");
    });
  };

  if (status === "empty")
    return null;
  if (status === "preparing")
    return <output className="px-2 text-sm">Preparing AR view</output>;
  if (status === "failed")
    return <div className="flex items-center gap-2 text-sm"><p>AR view could not open.</p><Button variant="ghost" size="sm" onClick={prepare}>Try again</Button></div>;

  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" onClick={onViewInAr} disabled={status === "launching"}>
        {status === "launching" ? "Opening AR…" : "View in AR"}
      </Button>
      {status === "unsupported" && <p className="max-w-xs text-xs text-muted-foreground">{CAD_AR_UNAVAILABLE}</p>}
      {status === "safari" && <p className="max-w-xs text-xs text-muted-foreground">{CAD_AR_SAFARI}</p>}
    </div>
  );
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
  isCancelled: () => boolean,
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
  await waitForViewerLoad(element);
  if (isCancelled())
    return;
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
