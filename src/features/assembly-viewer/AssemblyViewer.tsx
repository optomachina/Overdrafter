import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { Crosshair, Eye, EyeOff, Maximize, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { OcctReadResult } from "occt-import-js";
import type { CadPreviewSource } from "@/lib/cad-preview";
import { buildAssemblyTree, explodeOffsets, isAssemblyResult, summarizeBom, type AssemblyNode, type BomLine, type MeshBounds } from "./assembly-tree";
import { loadAssembly } from "./parse-step";
import { ViewInArButton } from "./ViewInArButton";
import { getArDeviceHint } from "./view-in-ar-helpers";
const CostedBomDialog = lazy(() => import("../assembly-bom/CostedBomDialog").then((module) => ({ default: module.CostedBomDialog })));

type SceneHandle = {
  fit: (indices?: number[]) => void;
  update: () => void;
};
export default function AssemblyViewer({ source, className, onClose, references, onBom, excludedBomGroups }: Readonly<{
  source: CadPreviewSource;
  excludedBomGroups?: ReadonlySet<string>;
  className?: string;
  onClose?: () => void;
  /** Shown above the component tree, e.g. the native assembly's reference check. */
  references?: ReactNode;
  /** Receives the parsed STEP's instance counts, so the page need not parse the STEP again. */
  onBom?: (bom: BomLine[]) => void;
}>) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<SceneHandle | null>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const [result, setResult] = useState<OcctReadResult | null>(null);
  const [error, setError] = useState(false);
  const [webglError, setWebglError] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [hidden, setHidden] = useState<number[]>([]);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [costedBomOpen, setCostedBomOpen] = useState(false);
  const [tab, setTab] = useState<"tree" | "bom">("tree");
  const [explode, setExplode] = useState(0);
  const [clip, setClip] = useState(false);
  const [axis, setAxis] = useState<"x" | "y" | "z">("x");
  const [clipPosition, setClipPosition] = useState(50);
  const [colorParts, setColorParts] = useState(false);
  const tree = useMemo(() => result ? buildAssemblyTree(result) : null, [result]);
  const bom = useMemo(() => tree ? summarizeBom(tree) : null, [tree]);
  const onBomRef = useRef(onBom);
  onBomRef.current = onBom;
  useEffect(() => {
    if (bom)
      onBomRef.current?.(bom);
  }, [bom]);
  const state = useRef({ selected, hovered, hidden, explode, clip, axis, clipPosition, colorParts });
  state.current = { selected, hovered, hidden, explode, clip, axis, clipPosition, colorParts };
  useEffect(() => {
    let active = true;
    setResult(null);
    setError(false);
    setWebglError(false);
    void loadAssembly(source).then((value) => {
      if (active)
        setResult(value);
    }).catch(() => {
      if (active)
        setError(true);
    });
    return () => {
      active = false;
    };
  }, [source]);
  useEffect(() => {
    scene.current?.update();
  }, [selected, hovered, hidden, explode, clip, axis, clipPosition, colorParts]);
  useEffect(() => {
    scene.current?.fit();
  }, [explode]);
  useEffect(() => {
    if (!result || !tree || !host.current)
      return;
    const container = host.current;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    }
    catch {
      setWebglError(true);
      return;
    }
    renderer.localClippingEnabled = true;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.appendChild(renderer.domElement);
    const world = new THREE.Scene();
    world.add(new THREE.HemisphereLight(0xffffff, 0x465368, 2));
    const light = new THREE.DirectionalLight(0xffffff, 1.5);
    light.position.set(5, 8, 9);
    world.add(light);
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000000);
    // STEP models are Z-up; start from a front-right isometric view.
    camera.up.set(0, 0, 1);
    camera.position.set(1, -1.2, 0.9);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.autoRotate = false;
    let userMovedCamera = false;
    controls.addEventListener("start", () => {
      userMovedCamera = true;
    });
    const meshes = createMeshes(result, world);
    const meshBounds: MeshBounds[] = meshes.map((mesh) => {
      const b = mesh.geometry.boundingBox!;
      return { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] };
    });
    const allNodes: AssemblyNode[] = [];
    const visit = (node: AssemblyNode) => {
      allNodes.push(node);
      node.children.forEach(visit);
    };
    visit(tree);
    const components = tree.children.length ? tree.children : [tree];
    const box = new THREE.Box3();
    meshes.forEach((mesh) => box.union(mesh.geometry.boundingBox!));
    const size = box.getSize(new THREE.Vector3());
    const fit = (indices?: number[]) => {
      const target = new THREE.Box3();
      meshes.forEach((mesh, i) => {
        if (mesh.visible && (!indices || indices.includes(i)))
          target.expandByObject(mesh);
      });
      if (target.isEmpty())
        return;
      const center = target.getCenter(new THREE.Vector3());
      const extent = target.getSize(new THREE.Vector3()).length() || 1;
      const direction = camera.position.clone().sub(controls.target).normalize();
      if (!direction.length())
        direction.set(1, 1, 1).normalize();
      camera.position.copy(center).addScaledVector(direction, extent * 1.8);
      camera.near = Math.max(extent / 10000, 0.001);
      camera.far = extent * 100;
      camera.updateProjectionMatrix();
      controls.target.copy(center);
      controls.update();
    };
    const update = () => {
      const s = state.current;
      const offsets = explodeOffsets(tree, meshBounds, s.explode / 100);
      const selectedNode = allNodes.find((n) => n.id === s.selected);
      const hoveredNode = allNodes.find((n) => n.id === s.hovered);
      const axisIndex = { x: 0, y: 1, z: 2 }[s.axis];
      const min = [box.min.x, box.min.y, box.min.z][axisIndex];
      const span = [size.x, size.y, size.z][axisIndex];
      const normal = new THREE.Vector3(s.axis === "x" ? -1 : 0, s.axis === "y" ? -1 : 0, s.axis === "z" ? -1 : 0);
      meshes.forEach((mesh, i) => {
        const componentIndex = components.findIndex((n) => n.descendantMeshIndices.includes(i));
        const offset = offsets[components[componentIndex]?.id] ?? [0, 0, 0];
        mesh.position.set(...offset);
        mesh.visible = !s.hidden.includes(i);
        const original = result.meshes[i].color;
        const fileColor = original ? new THREE.Color(...original) : new THREE.Color(0xbac7d5);
        const color = s.colorParts && componentIndex >= 0
          ? new THREE.Color().setHSL(componentIndex / Math.max(components.length, 1), 0.65, 0.55)
          : fileColor;
        if (selectedNode?.descendantMeshIndices.includes(i))
          color.lerp(new THREE.Color(0xffa500), 0.65);
        else if (hoveredNode?.descendantMeshIndices.includes(i))
          color.lerp(new THREE.Color(0xffd980), 0.45);
        mesh.material.color.copy(color);
        mesh.material.clippingPlanes = s.clip ? [new THREE.Plane(normal, min + span * s.clipPosition / 100)] : [];
        mesh.material.needsUpdate = true;
      });
    };
    scene.current = { fit, update };
    update();
    fit();
    const resize = () => {
      const width = container.clientWidth, height = container.clientHeight;
      if (!width || !height)
        return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      if (!userMovedCamera)
        fit();
    };
    resize();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
    observer?.observe(container);
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const pick = (event: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(meshes.filter((m) => m.visible))[0];
      if (!hit)
        return;
      const index = hit.object.userData.index as number;
      const node = [...allNodes].reverse().find((n) => n.meshIndices.includes(index));
      if (node) {
        setCollapsed([]);
        setTab("tree");
        setSelected(node.id);
        window.setTimeout(() => rows.current.get(node.id)?.scrollIntoView?.({ block: "nearest" }), 0);
      }
    };
    renderer.domElement.addEventListener("click", pick);
    let frame = 0;
    const render = () => {
      controls.update();
      renderer.render(world, camera);
      frame = requestAnimationFrame(render);
    };
    render();
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      renderer.domElement.removeEventListener("click", pick);
      controls.dispose();
      meshes.forEach((mesh) => {
        mesh.geometry.dispose();
        mesh.material.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
      scene.current = null;
    };
  }, [result, tree]);
  const select = (node: AssemblyNode) => {
    setSelected(node.id);
    scene.current?.fit(node.descendantMeshIndices);
  };
  const row = (node: AssemblyNode) => (<AssemblyTreeRow key={node.id} node={node} selected={selected} collapsed={collapsed} hidden={hidden} meshCount={result?.meshes.length ?? 0} rows={rows.current} onSelect={select} onHover={setHovered} onCollapse={setCollapsed} onHiddenChange={setHidden} />);
  return (<div className={`flex h-full min-h-0 flex-col md:flex-row ${className ?? ""}`}>
    {tree && !isAssemblyResult(result!) && (<p className="border-b p-3 text-sm font-medium md:hidden">{findPartName(tree)}</p>)}
    <div className="flex min-h-0 flex-col md:w-72 md:shrink-0 md:border-r">
      {references && (
        // pr-12 keeps the text clear of the dialog's close button, which sits over the top right on narrow screens.
        <aside aria-label="Reference check" className="max-h-40 shrink-0 overflow-auto border-b p-3 pr-12 md:max-h-[45%] md:pr-3">{references}</aside>
      )}
      <details open className={`${tree && !isAssemblyResult(result!) ? "hidden md:block" : ""} max-h-48 overflow-auto border-b p-3 md:max-h-none md:min-h-0 md:flex-1 md:border-b-0`}>
        <summary className="cursor-pointer md:hidden">Components</summary>
        <Tabs value={tab} onValueChange={(value) => setTab(value as "tree" | "bom")}>
          <TabsList>
            <TabsTrigger value="tree">Components</TabsTrigger>
            <TabsTrigger value="bom">BOM</TabsTrigger>
          </TabsList>
          <TabsContent value="tree">{tree && <ul role="tree">{row(tree)}</ul>}</TabsContent>
          <TabsContent value="bom">
            {bom && <ul>{bom.map((item) => <li key={item.name}>{item.name} × {item.quantity}</li>)}</ul>}
            {result && isAssemblyResult(result) && (
              <Button className="mt-3" onClick={() => setCostedBomOpen(true)}>Costed BOM</Button>
            )}
          </TabsContent>
        </Tabs>
      </details>
    </div>
    {result && costedBomOpen && (
      <Suspense fallback={null}>
        <CostedBomDialog excludedGroups={excludedBomGroups} result={result} open={costedBomOpen} onOpenChange={setCostedBomOpen} />
      </Suspense>
    )}
    <div className="relative min-h-64 flex-1">
      <div ref={host} className="absolute inset-0" />
      {!result && !error && <p className="absolute inset-0 grid place-items-center">Loading and meshing STEP file…</p>}
      {error && <p className="absolute inset-0 grid place-items-center">Couldn't read this STEP file</p>}
      {webglError && <p className="absolute inset-0 grid place-items-center">3D needs WebGL</p>}
      {result && <ViewerToolbar result={result} hidden={hidden} name={tree ? findPartName(tree) : source.fileName} explode={explode} setExplode={setExplode} clip={clip} setClip={setClip} axis={axis} setAxis={setAxis} clipPosition={clipPosition} setClipPosition={setClipPosition} colorParts={colorParts} setColorParts={setColorParts} onFit={() => scene.current?.fit()} onShowAll={() => setHidden([])} onClose={onClose} />}
    </div>
  </div>);
}
type TreeRowProps = {
  node: AssemblyNode;
  selected: string | null;
  collapsed: string[];
  hidden: number[];
  meshCount: number;
  rows: Map<string, HTMLLIElement>;
  onSelect: (node: AssemblyNode) => void;
  onHover: (id: string | null) => void;
  onCollapse: React.Dispatch<React.SetStateAction<string[]>>;
  onHiddenChange: React.Dispatch<React.SetStateAction<number[]>>;
};
function AssemblyTreeRow(props: Readonly<TreeRowProps>) {
  const { node, selected, collapsed, hidden, meshCount, rows, onSelect, onHover, onCollapse, onHiddenChange } = props;
  const isCollapsed = collapsed.includes(node.id);
  const isHidden = node.descendantMeshIndices.every((index) => hidden.includes(index));
  return (<li role="treeitem" aria-selected={selected === node.id} ref={(element) => {
    if (element)
      rows.set(node.id, element);
    else
      rows.delete(node.id);
  }} className="my-1 ml-3">
    <div className={`flex items-center gap-1 rounded ${selected === node.id ? "bg-accent" : ""}`} onMouseEnter={() => onHover(node.id)} onMouseLeave={() => onHover(null)}>
      {node.children.length > 0 && <Button variant="ghost" size="sm" aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${node.name}`} onClick={() => onCollapse((value) => isCollapsed ? value.filter((id) => id !== node.id) : [...value, node.id])}>{isCollapsed ? "+" : "−"}</Button>}
      <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start truncate px-1" onClick={() => onSelect(node)}>{node.name}</Button>
      <Button variant="ghost" size="sm" className="hidden px-2 md:inline-flex" aria-label={`${isHidden ? "Show" : "Hide"} ${node.name}`} onClick={() => onHiddenChange((value) => isHidden ? value.filter((index) => !node.descendantMeshIndices.includes(index)) : [...new Set([...value, ...node.descendantMeshIndices])])}>{isHidden ? <EyeOff /> : <Eye />}</Button>
      <Button variant="ghost" size="sm" className="hidden px-2 md:inline-flex" aria-label={`Isolate ${node.name}`} onClick={() => onHiddenChange(Array.from({ length: meshCount }, (_, index) => index).filter((index) => !node.descendantMeshIndices.includes(index)))}><Crosshair /></Button>
    </div>
    {!isCollapsed && node.children.length > 0 && <ul>{node.children.map((child) => <AssemblyTreeRow key={child.id} {...props} node={child} />)}</ul>}
  </li>);
}
function findPartName(node: AssemblyNode): string {
  if (node.meshIndices.length)
    return node.name;
  const child = node.children.find((item) => item.descendantMeshIndices.length);
  return child ? findPartName(child) : node.name;
}
type ToolbarProps = {
  result: OcctReadResult;
  hidden: number[];
  name: string;
  explode: number;
  setExplode: (value: number) => void;
  clip: boolean;
  setClip: (value: boolean) => void;
  axis: "x" | "y" | "z";
  setAxis: (value: "x" | "y" | "z") => void;
  clipPosition: number;
  setClipPosition: (value: number) => void;
  colorParts: boolean;
  setColorParts: (value: boolean) => void;
  onFit: () => void;
  onShowAll: () => void;
  onClose?: () => void;
};
function ViewerToolbar({ result, hidden, name, explode, setExplode, clip, setClip, axis, setAxis, clipPosition, setClipPosition, colorParts, setColorParts, onFit, onShowAll, onClose }: Readonly<ToolbarProps>) {
  const device = useMemo(getArDeviceHint, []);
  return (<div className="absolute left-2 top-2 flex max-w-full flex-wrap items-center gap-2 rounded bg-background/90 p-2 text-sm">
    <Button variant="outline" size="sm" aria-label="Fit to view" onClick={onFit}><Maximize /></Button>
    <ViewInArButton result={result} hidden={hidden} name={name} device={device} />
    <span className="hidden items-center gap-2 md:flex">
      <Button variant="ghost" size="sm" aria-label="Show all components" onClick={onShowAll}>Show all</Button>
      {isAssemblyResult(result) && <label>Explode <input className="accent-primary" aria-label="Explode" type="range" min="0" max="100" value={explode} onChange={(event) => setExplode(+event.target.value)} /></label>}
      <label className="flex items-center gap-1"><Checkbox checked={clip} onCheckedChange={(value) => setClip(value === true)} /> Clip</label>
      {clip && <><select aria-label="Clipping axis" value={axis} onChange={(event) => setAxis(event.target.value as typeof axis)}><option value="x">X</option><option value="y">Y</option><option value="z">Z</option></select><input className="accent-primary" aria-label="Clipping position" type="range" value={clipPosition} onChange={(event) => setClipPosition(+event.target.value)} /></>}
      <label className="flex items-center gap-1"><Checkbox checked={colorParts} onCheckedChange={(value) => setColorParts(value === true)} /> Color by part</label>
    </span>
    {onClose && <Button variant="ghost" size="sm" aria-label="Close viewer" onClick={onClose}><X /></Button>}
    {result.meshes.reduce((sum, mesh) => sum + mesh.index.array.length / 3, 0) > 1500000 && <p>Large model: more than 1,500,000 triangles may affect performance.</p>}
  </div>);
}
function createMeshes(result: OcctReadResult, world: THREE.Scene) {
  return result.meshes.map((mesh, index) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(mesh.attributes.position.array, 3));
    geometry.setIndex(mesh.index.array);
    if (mesh.attributes.normal?.array.length)
      geometry.setAttribute("normal", new THREE.Float32BufferAttribute(mesh.attributes.normal.array, 3));
    else
      geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    const material = new THREE.MeshStandardMaterial({ color: mesh.color ? new THREE.Color(...mesh.color) : new THREE.Color(0xbac7d5), roughness: 0.75 });
    const object = new THREE.Mesh(geometry, material);
    object.userData.index = index;
    world.add(object);
    return object;
  });
}
