import { importMeshFile, type RobotMeshAsset } from "../lib/robotics/mesh.ts";

export interface MeshWorkerRequest {
  type: "parse";
  id: number;
  fileName: string;
  bytes: Uint8Array;
}

export type MeshWorkerResponse =
  | { type: "result"; id: number; asset: RobotMeshAsset }
  | { type: "error"; id: number; message: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<MeshWorkerRequest>) => void) | null;
  postMessage: (message: MeshWorkerResponse) => void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  const message = event.data;
  if (!message || message.type !== "parse") return;
  try {
    const parsed = importMeshFile(message.fileName, message.bytes);
    scope.postMessage({ type: "result", id: message.id, asset: parsed.asset });
  } catch (error) {
    scope.postMessage({
      type: "error",
      id: message.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
