import type { OcctReadResult } from "occt-import-js";
import { ViewInArButton } from "@/features/assembly-viewer/ViewInArButton";

const edge = 100;
const sampleCube = {
  success: true,
  meshes: [{
    attributes: {
      position: {
        array: [
          0, 0, 0, edge, 0, 0, edge, edge, 0, 0, edge, 0,
          0, 0, edge, edge, 0, edge, edge, edge, edge, 0, edge, edge,
        ],
      },
    },
    index: {
      array: [
        0, 2, 1, 0, 3, 2,
        4, 5, 6, 4, 6, 7,
        0, 1, 5, 0, 5, 4,
        3, 7, 6, 3, 6, 2,
        0, 4, 7, 0, 7, 3,
        1, 2, 6, 1, 6, 5,
      ],
    },
    color: [0.73, 0.78, 0.84],
  }],
  root: { name: "Sample cube", meshes: [0], children: [] },
} as unknown as OcctReadResult;

export default function CadArPreview() {
  return (
    <main className="p-6">
      <p>SAMPLE DATA</p>
      <h1>View in AR preview</h1>
      <p>A 100 mm cube used to check the View in AR control. It is not a customer file.</p>
      <div className="mt-4 rounded border bg-background p-2">
        <ViewInArButton result={sampleCube} hidden={[]} name="Sample cube" />
      </div>
    </main>
  );
}
