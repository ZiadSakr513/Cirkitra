import { MESH_LIMITS, type RobotMeshAsset } from "../lib/robotics/mesh.ts";
import type { MeshWorkerRequest, MeshWorkerResponse } from "./robot-mesh.worker.ts";

const MESH_WORKER_TIMEOUT_MS = 15_000;
const STEP_API_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

function parseInWorker(fileName: string, bytes: Uint8Array): Promise<RobotMeshAsset> {
  return new Promise((resolve, reject) => {
    if (typeof Worker === "undefined") {
      reject(new Error("Mesh parsing workers are unavailable in this environment."));
      return;
    }
    const worker = new Worker(new URL("./robot-mesh.worker.ts", import.meta.url), { type: "module" });
    const id = 1;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error(`Mesh parsing timed out after ${MESH_WORKER_TIMEOUT_MS / 1000} s.`)));
    }, MESH_WORKER_TIMEOUT_MS);
    worker.onmessage = (event: MessageEvent<MeshWorkerResponse>) => {
      const message = event.data;
      if (!message || message.id !== id) return;
      if (message.type === "result") finish(() => resolve(message.asset));
      else finish(() => reject(new Error(message.message)));
    };
    worker.onerror = (event) => {
      finish(() => reject(new Error(event.message || "Mesh parsing worker failed.")));
    };
    const request: MeshWorkerRequest = { type: "parse", id, fileName, bytes };
    worker.postMessage(request, [bytes.buffer]);
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let output = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    output += alphabet[a >> 2]! + alphabet[((a & 3) << 4) | (b >> 4)]!;
    output += i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)]! : "=";
    output += i + 2 < bytes.length ? alphabet[c & 63]! : "=";
  }
  return output;
}

async function convertStepOnServer(fileName: string, bytes: Uint8Array): Promise<RobotMeshAsset> {
  const response = await fetch("/api/robot/import-step", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileName, dataBase64: bytesToBase64(bytes) }),
  });
  const text = await response.text();
  if (text.length > STEP_API_MAX_RESPONSE_BYTES) throw new Error("STEP conversion response was too large.");
  let body: { asset?: RobotMeshAsset; error?: string } = {};
  try {
    body = JSON.parse(text) as { asset?: RobotMeshAsset; error?: string };
  } catch {
    throw new Error("STEP conversion returned an invalid response.");
  }
  if (!response.ok || !body.asset) throw new Error(body.error ?? `STEP conversion failed (${response.status}).`);
  return body.asset;
}

/** Import an STL/OBJ/GLB (in a dedicated worker) or STEP/STP file (isolated server converter). */
export async function importMeshAssetFile(fileName: string, bytes: Uint8Array): Promise<RobotMeshAsset> {
  if (bytes.byteLength === 0) throw new Error("Mesh file is empty.");
  if (bytes.byteLength > MESH_LIMITS.maxFileBytes) {
    throw new Error(`Mesh file is ${bytes.byteLength} bytes; the limit is ${MESH_LIMITS.maxFileBytes} bytes.`);
  }
  const extension = fileName.toLowerCase().split(".").pop() ?? "";
  if (extension === "step" || extension === "stp") return convertStepOnServer(fileName, bytes);
  return parseInWorker(fileName, bytes);
}
