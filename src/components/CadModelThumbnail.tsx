import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import type { OcctMesh } from "occt-import-js";
import { isStepPreviewableFile, loadCadPreview, type CadPreviewSource } from "@/lib/cad-preview";
import { cn } from "@/lib/utils";

type PreviewStatus = "loading" | "ready" | "error";

interface CadModelThumbnailProps {
  readonly source: CadPreviewSource;
  readonly className?: string;
  readonly fallbackActionLabel?: string;
  readonly onFallbackAction?: () => void;
  /** Disable motion when comparing exact candidates; existing thumbnail behavior defaults to rotation. */
  readonly autoRotate?: boolean;
  /**
   * `fit` (OVD-1227): frame the model's bounds to fill the viewport, refitting on resize until the user
   * orbits. `default` keeps the fixed-distance thumbnail camera.
   */
  readonly framing?: "default" | "fit";
}

/** Headroom around a fitted model, so its silhouette never touches the frame. */
const FIT_MARGIN = 1.08;
/** Azimuths sampled while auto-rotating, so no turn clips the model. */
const FIT_ROTATION_SAMPLES = 16;

/**
 * Renders an interactive CAD thumbnail for previewable STEP files and a fallback
 * action surface when preview generation fails.
 */
export function CadModelThumbnail({
  source,
  className,
  fallbackActionLabel = "Download CAD file",
  onFallbackAction,
  autoRotate = true,
  framing = "default",
}: CadModelThumbnailProps) {
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const previewable = useMemo(() => isStepPreviewableFile(source.fileName), [source.fileName]);
  const [status, setStatus] = useState<PreviewStatus>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const host = canvasHostRef.current;

    if (!host || !previewable) {
      setStatus("error");
      setErrorMessage("Preview only supports STEP files.");
      return;
    }

    let animationFrame = 0;
    let resizeObserver: ResizeObserver | null = null;
    let disposed = false;
    let renderer:
      | {
          render: () => void;
          dispose: () => void;
          domElement: HTMLCanvasElement;
        }
      | undefined;
    let controls:
      | {
          update: () => void;
          dispose: () => void;
        }
      | undefined;
    let scene:
      | {
          traverse: (callback: (node: { geometry?: { dispose?: () => void }; material?: unknown }) => void) => void;
        }
      | undefined;

    host.replaceChildren();
    setStatus("loading");
    setErrorMessage(null);

    void (async () => {
      try {
        const [{ OrbitControls }, THREE, result] = await Promise.all([
          import("three/examples/jsm/controls/OrbitControls.js"),
          import("three"),
          loadCadPreview(source),
        ]);

        if (disposed || !canvasHostRef.current) {
          return;
        }

        const nextRenderer = new THREE.WebGLRenderer({
          antialias: true,
          alpha: true,
          powerPreference: "high-performance",
        });
        nextRenderer.setClearColor(0x000000, 0);
        nextRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        nextRenderer.outputColorSpace = THREE.SRGBColorSpace;
        nextRenderer.sortObjects = true;

        const nextScene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(24, 1, 0.01, 10_000);
        const nextControls = new OrbitControls(camera, nextRenderer.domElement);
        const modelGroup = new THREE.Group();

        const ambientLight = new THREE.HemisphereLight(0xf8fbff, 0x213047, 1.7);
        const keyLight = new THREE.DirectionalLight(0xffffff, 1.4);
        keyLight.position.set(5, 8, 9);
        const fillLight = new THREE.DirectionalLight(0xb7d4ff, 0.55);
        fillLight.position.set(-4, 1.5, -6);

        nextScene.add(ambientLight, keyLight, fillLight, modelGroup);

        const bodyMaterial = new THREE.MeshStandardMaterial({
          color: 0xe8edf3,
          metalness: 0.05,
          roughness: 0.82,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        });
        const edgeMaterial = new THREE.LineBasicMaterial({
          color: 0x0f1724,
          transparent: true,
          opacity: 0.5,
        });

        for (const mesh of result.meshes) {
          appendPreviewMesh(THREE, modelGroup, mesh, bodyMaterial, edgeMaterial);
        }
        bodyMaterial.dispose();
        edgeMaterial.dispose();

        const bounds = new THREE.Box3().setFromObject(modelGroup);
        const center = bounds.getCenter(new THREE.Vector3());
        const size = bounds.getSize(new THREE.Vector3());
        const maxDimension = Math.max(size.x, size.y, size.z, 1);

        const fit = framing === "fit";
        modelGroup.position.sub(center);
        if (!fit) {
          modelGroup.position.y += maxDimension * 0.06;
        }

        const viewDirection = new THREE.Vector3(1, 0.82, 1.15).normalize();
        const worldUp = new THREE.Vector3(0, 1, 0);
        const fittedBounds = new THREE.Box3().setFromObject(modelGroup);
        const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((index) => new THREE.Vector3(
          index & 1 ? fittedBounds.max.x : fittedBounds.min.x,
          index & 2 ? fittedBounds.max.y : fittedBounds.min.y,
          index & 4 ? fittedBounds.max.z : fittedBounds.min.z,
        ));
        // The distance at which every bounding-box corner projects inside the frustum, for each sampled azimuth.
        const fitDistance = (aspect: number) => {
          const verticalTan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
          const horizontalTan = verticalTan * aspect;
          const samples = autoRotate ? FIT_ROTATION_SAMPLES : 1;
          let needed = 0;
          for (let sample = 0; sample < samples; sample += 1) {
            const direction = viewDirection.clone().applyAxisAngle(worldUp, (2 * Math.PI * sample) / samples);
            const right = new THREE.Vector3().crossVectors(worldUp, direction).normalize();
            const up = new THREE.Vector3().crossVectors(direction, right).normalize();
            for (const corner of corners) {
              const along = corner.dot(direction);
              needed = Math.max(
                needed,
                along + Math.abs(corner.dot(right)) / horizontalTan,
                along + Math.abs(corner.dot(up)) / verticalTan,
              );
            }
          }
          return needed * FIT_MARGIN;
        };

        const distance = maxDimension * 2.3;
        camera.position.set(distance, distance * 0.82, distance * 1.15);
        camera.near = Math.max(maxDimension / 200, 0.01);
        camera.far = maxDimension * 20;
        camera.lookAt(0, 0, 0);
        camera.updateProjectionMatrix();

        nextControls.enableDamping = true;
        nextControls.enablePan = false;
        nextControls.minDistance = maxDimension * 0.7;
        nextControls.maxDistance = maxDimension * 5;
        // Refit on resize only until the user takes the camera.
        let userMovedCamera = false;
        nextControls.addEventListener("start", () => {
          userMovedCamera = true;
        });
        nextControls.autoRotate = autoRotate;
        nextControls.autoRotateSpeed = 2;
        nextControls.target.set(0, 0, 0);
        nextControls.update();

        const resizeRenderer = () => {
          const width = canvasHostRef.current?.clientWidth ?? 0;
          const height = canvasHostRef.current?.clientHeight ?? 0;

          if (width === 0 || height === 0) {
            return;
          }

          // Keep canvas layout size pinned to the host element. With high-DPI
          // displays, omitting style updates can cause the canvas box to exceed
          // its container and offset model centering.
          nextRenderer.setSize(width, height, true);
          camera.aspect = width / height;
          if (fit && !userMovedCamera) {
            const fitted = fitDistance(camera.aspect);
            nextControls.maxDistance = Math.max(maxDimension * 5, fitted * 2);
            camera.far = Math.max(maxDimension * 20, fitted * 4);
            camera.position.setLength(fitted);
          }
          camera.updateProjectionMatrix();
        };

        resizeRenderer();
        canvasHostRef.current.replaceChildren(nextRenderer.domElement);
        resizeObserver = new ResizeObserver(() => {
          resizeRenderer();
        });
        resizeObserver.observe(canvasHostRef.current);

        const renderFrame = () => {
          nextControls.update();
          nextRenderer.render(nextScene, camera);
          animationFrame = window.requestAnimationFrame(renderFrame);
        };

        renderer = nextRenderer;
        controls = nextControls;
        scene = nextScene;
        setStatus("ready");
        renderFrame();
      } catch (error) {
        if (disposed) {
          return;
        }

        host.replaceChildren();
        setStatus("error");
        setErrorMessage(resolveCadPreviewErrorMessage(error));
      }
    })();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(animationFrame);
      resizeObserver?.disconnect();
      controls?.dispose();

      scene?.traverse((node) => {
        node.geometry?.dispose?.();

        if (Array.isArray(node.material)) {
          node.material.forEach((material) => {
            disposeThreeResource(material);
          });
        } else {
          disposeThreeResource(node.material);
        }
      });

      renderer?.dispose();
      host.replaceChildren();
    };
  }, [previewable, source, source.cacheKey, source.fileName, autoRotate, framing]);

  return (
    <div
      aria-label={`CAD preview for ${source.fileName}`}
      className={cn(
        "relative isolate overflow-hidden rounded-surface-lg border border-border bg-[radial-gradient(circle_at_top,hsl(var(--primary)/0.18),transparent_52%),linear-gradient(180deg,rgba(255,255,255,0.16),rgba(7,11,18,0.92))] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]",
        className,
      )}
    >
      <div ref={canvasHostRef} className="absolute inset-0" />

      {status !== "ready" ? (
        <div
          className={cn(
            "absolute inset-0 flex flex-col items-center justify-center gap-3 bg-muted text-center text-foreground",
            status === "error" ? "pointer-events-auto" : "pointer-events-none",
          )}
        >
          {status === "loading" ? (
            <>
              <div className="rounded-full border border-border bg-muted p-3">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
              <div>
                <p className="text-sm font-medium">Generating preview</p>
                <p className="mt-1 text-xs text-muted-foreground">Meshing the STEP file locally in your browser.</p>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-full border border-border bg-accent p-3 text-foreground">
                <AlertCircle className="h-6 w-6" />
              </div>
              <div className="max-w-[12rem] px-3">
                <p className="text-sm font-medium">Preview unavailable</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {errorMessage ?? "This STEP file could not be rendered into a thumbnail."}
                </p>
              </div>
              {onFallbackAction ? (
                <button
                  type="button"
                  className="rounded-full border border-border bg-accent px-3 py-1.5 text-xs font-medium text-foreground transition hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  onClick={onFallbackAction}
                >
                  {fallbackActionLabel}
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function appendPreviewMesh(
  THREE: typeof import("three"),
  target: InstanceType<typeof import("three")["Group"]>,
  mesh: OcctMesh,
  bodyMaterial: InstanceType<typeof import("three")["MeshStandardMaterial"]>,
  edgeMaterial: InstanceType<typeof import("three")["LineBasicMaterial"]>,
) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(mesh.attributes.position.array, 3));
  geometry.setIndex(mesh.index.array);

  if (mesh.attributes.normal?.array?.length) {
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(mesh.attributes.normal.array, 3));
  } else {
    geometry.computeVertexNormals();
  }

  const body = new THREE.Mesh(geometry, bodyMaterial.clone());
  body.renderOrder = 1;
  target.add(body);

  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry, 32),
    edgeMaterial.clone(),
  );
  edges.renderOrder = 2;
  target.add(edges);
}

function disposeThreeResource(resource: unknown) {
  if (!resource || typeof resource !== "object" || !("dispose" in resource)) {
    return;
  }

  const disposable = resource as { dispose?: () => void };

  if (typeof disposable.dispose === "function") {
    disposable.dispose();
  }
}

function resolveCadPreviewErrorMessage(error: unknown): string {
  const fallback = "3D preview is unavailable in this browser. Download the CAD file to continue.";

  if (!(error instanceof Error)) {
    return fallback;
  }

  const message = error.message.toLowerCase();
  const webGlFailureHints = [
    "webgl",
    "context",
    "gpu",
    "offscreen",
    "canvas",
    "unsupported",
    "not available",
  ];

  if (webGlFailureHints.some((hint) => message.includes(hint))) {
    return fallback;
  }

  return error.message;
}
