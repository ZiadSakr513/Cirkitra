declare module "occt-import-js" {
  export interface OcctMesh {
    name?: string;
    index?: { array: number[] };
    attributes?: { position?: { array: number[] } };
  }
  export interface OcctResult {
    success: boolean;
    meshes?: OcctMesh[];
  }
  export interface OcctInstance {
    ReadStepFile(content: Uint8Array, params: Record<string, unknown> | null): OcctResult;
  }
  export interface OcctImportOptions {
    locateFile?: (path: string, scriptDirectory?: string) => string;
    wasmBinary?: Uint8Array;
  }
  const occtimport: (options?: OcctImportOptions) => Promise<OcctInstance>;
  export default occtimport;
}
