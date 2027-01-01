import { compileRobotToMjcf } from "./compiler.ts";
import { clampNumber, radiansToDegrees } from "./math.ts";
import { MATERIAL_IDS, isMaterialId, type MaterialId } from "./materials.ts";
import { buildMeshPartFromAsset, importMeshFile, type RobotMeshAsset } from "./mesh.ts";
import { linkAabb } from "./parts.ts";
import {
  ROBOTICS_LIMITS,
  ROBOTICS_SCHEMA_VERSION,
  safeParseRoboticsProject,
  type RoboticsProject,
  type RobotJoint,
  type RobotJointActuator,
  type RobotLink,
  type RobotPart,
  type Vec3,
} from "./schema.ts";
import { isServoModelId } from "./servos.ts";
import { MATERIAL_RGBA, parseUrdfMetadataComment, type UrdfExportMetadata } from "./urdf.ts";
import { childElements, firstChild, parseXml, XmlParseError, type XmlElement } from "./xml.ts";
import { readZip, ZipError } from "./zip.ts";

export const MAX_URDF_ZIP_BYTES = 8 * 1024 * 1024;
export const MAX_URDF_XML_LENGTH = 2_000_000;
const MAX_URDF_WARNINGS = 16;

export class UrdfImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UrdfImportError";
  }
}

export interface UrdfImportResult {
  robot: RoboticsProject;
  warnings: string[];
  source: { robotName: string; linkCount: number; jointCount: number };
}

interface ImportContext {
  meshEntries?: Map<string, Uint8Array>;
  urdfPath?: string;
  warnings: string[];
}

function addWarning(warnings: string[], message: string): void {
  if (warnings.length < MAX_URDF_WARNINGS && !warnings.includes(message)) warnings.push(message);
}

function localName(name: string): string {
  const index = name.indexOf(":");
  return index >= 0 ? name.slice(index + 1) : name;
}

function parseNumber(value: string | undefined, label: string): number {
  if (value === undefined || value.trim() === "") throw new UrdfImportError(`${label} is required.`);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new UrdfImportError(`${label} must be a finite number.`);
  return parsed;
}

function parseOptionalNumber(value: string | undefined, label: string): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  return parseNumber(value, label);
}

function parseVector(value: string | undefined, expected: number, label: string, fallback?: readonly number[]): number[] {
  if (value === undefined || value.trim() === "") {
    if (fallback) return [...fallback];
    throw new UrdfImportError(`${label} is required.`);
  }
  const parts = value.trim().split(/\s+/);
  if (parts.length !== expected) throw new UrdfImportError(`${label} must contain ${expected} numbers.`);
  return parts.map((part, index) => parseNumber(part, `${label}[${index}]`));
}

interface ParsedOrigin {
  xyz: Vec3;
  rpy: Vec3;
}

function parseOrigin(element: XmlElement | undefined, label: string): ParsedOrigin {
  if (!element) return { xyz: [0, 0, 0], rpy: [0, 0, 0] };
  const xyz = parseVector(element.attributes.xyz, 3, `${label} xyz`, [0, 0, 0]) as Vec3;
  const rpy = parseVector(element.attributes.rpy, 3, `${label} rpy`, [0, 0, 0]) as Vec3;
  return { xyz, rpy };
}

function rotationDegFromRpy(rpy: Vec3): Vec3 | undefined {
  const degrees: Vec3 = [radiansToDegrees(rpy[0]), radiansToDegrees(rpy[1]), radiansToDegrees(rpy[2])];
  return degrees.every((value) => Math.abs(value) < 1e-6) ? undefined : degrees;
}

function parseRgba(value: string | undefined, label: string): [number, number, number, number] | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parts = parseVector(value, 4, label);
  if (parts.some((part) => part < 0 || part > 1)) throw new UrdfImportError(`${label} components must be between 0 and 1.`);
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
}

function nearestMaterialId(rgba: readonly number[] | undefined): MaterialId {
  if (!rgba) return "aluminum";
  let best: MaterialId = "aluminum";
  let bestDistance = Infinity;
  for (const id of MATERIAL_IDS) {
    const reference = MATERIAL_RGBA[id];
    const distance = (rgba[0]! - reference[0]) ** 2 + (rgba[1]! - reference[1]) ** 2 + (rgba[2]! - reference[2]) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = id;
    }
  }
  return best;
}

function resolveMaterialReference(
  reference: string | undefined,
  inlineElement: XmlElement | undefined,
  materialMap: Map<string, MaterialId>,
  knownMaterials: Map<string, MaterialId>,
  label: string,
): MaterialId | undefined {
  if (inlineElement) {
    const colorElement = firstChild(inlineElement, "color");
    const rgba = parseRgba(colorElement?.attributes.rgba, `${label} material color rgba`);
    if (rgba) return nearestMaterialId(rgba);
    const name = inlineElement.attributes.name;
    if (name) {
      if (knownMaterials.has(name)) return knownMaterials.get(name);
      if (isMaterialId(name.toLowerCase())) return name.toLowerCase() as MaterialId;
      if (materialMap.has(name)) return materialMap.get(name);
    }
    return undefined;
  }
  if (!reference) return undefined;
  if (knownMaterials.has(reference)) return knownMaterials.get(reference);
  if (isMaterialId(reference.toLowerCase())) return reference.toLowerCase() as MaterialId;
  return materialMap.get(reference);
}

function parseMaterialColor(element: XmlElement, label: string): MaterialId | undefined {
  const colorElement = firstChild(element, "color");
  if (!colorElement) return undefined;
  return nearestMaterialId(parseRgba(colorElement.attributes.rgba, `${label} color rgba`));
}

function safePathSegments(path: string): string[] | null {
  const segments: string[] = [];
  for (const raw of path.replace(/\\/g, "/").split("/")) {
    if (!raw || raw === ".") continue;
    if (raw === "..") {
      if (!segments.length) return null;
      segments.pop();
    } else {
      segments.push(raw);
    }
  }
  return segments;
}

function validateMeshReference(filename: string, context: ImportContext, label: string): void {
  if (!context.meshEntries) return;
  if (/^(?:file:|https?:|ftp:)/i.test(filename)) {
    throw new UrdfImportError(`${label} uses an unsupported mesh URI "${filename}"; only archive-relative or package:// URIs are supported.`);
  }
  let candidates: string[] = [];
  if (filename.startsWith("package://")) {
    const remainder = filename.slice("package://".length);
    const segments = safePathSegments(remainder);
    if (!segments || segments.length < 2) {
      throw new UrdfImportError(`${label} has an invalid package:// mesh URI "${filename}".`);
    }
    const relative = segments.slice(1).join("/");
    for (const path of context.meshEntries.keys()) {
      if (path === relative || path.endsWith(`/${relative}`)) candidates.push(path);
    }
    candidates = [...new Set(candidates)];
    if (candidates.length === 0) {
      throw new UrdfImportError(`${label} references mesh "${filename}", which is not present in the archive.`);
    }
    return;
  }
  if (filename.startsWith("/") || /^[A-Za-z]:/.test(filename)) {
    throw new UrdfImportError(`${label} uses an absolute mesh path "${filename}"; use archive-relative or package:// paths.`);
  }
  const baseDir = context.urdfPath ? context.urdfPath.replace(/[^/]+$/, "") : "";
  const segments = safePathSegments(`${baseDir}${filename}`);
  if (segments) {
    const candidate = segments.join("/");
    if (context.meshEntries.has(candidate)) return;
    candidates.push(candidate);
  }
  for (const path of context.meshEntries.keys()) {
    if (path === filename || path.endsWith(`/${filename}`)) candidates.push(path);
  }
  if (![...new Set(candidates)].some((path) => context.meshEntries!.has(path))) {
    throw new UrdfImportError(`${label} references mesh "${filename}", which is not present in the archive.`);
  }
}

function resolveMeshEntryPath(filename: string, context: ImportContext): string | undefined {
  const entries = context.meshEntries;
  if (!entries) return undefined;
  const candidates: string[] = [];
  if (filename.startsWith("package://")) {
    const segments = safePathSegments(filename.slice("package://".length));
    if (!segments || segments.length < 2) return undefined;
    const relative = segments.slice(1).join("/");
    for (const path of entries.keys()) if (path === relative || path.endsWith(`/${relative}`)) candidates.push(path);
  } else if (!filename.startsWith("/") && !/^[A-Za-z]:/.test(filename)) {
    const baseDir = context.urdfPath ? context.urdfPath.replace(/[^/]+$/, "") : "";
    const segments = safePathSegments(`${baseDir}${filename}`);
    if (segments) {
      const candidate = segments.join("/");
      if (entries.has(candidate)) return candidate;
      candidates.push(candidate);
    }
    for (const path of entries.keys()) if (path === filename || path.endsWith(`/${filename}`)) candidates.push(path);
  }
  return [...new Set(candidates)].find((path) => entries.has(path));
}

type GeometryInfo =
  | { type: "box"; size: Vec3 }
  | { type: "cylinder"; radius: number; length: number }
  | { type: "mesh"; filename: string };

function parseGeometryInfo(geometry: XmlElement | undefined, linkName: string, label: string, context: ImportContext): GeometryInfo {
  if (!geometry) throw new UrdfImportError(`${label} on link "${linkName}" is missing a <geometry> element.`);
  const geometryChildren = geometry.children.filter((child) => !child.name.startsWith("<!--"));
  if (geometryChildren.length !== 1) {
    throw new UrdfImportError(`${label} on link "${linkName}" must contain exactly one geometry element.`);
  }
  const shape = geometryChildren[0]!;
  const kind = localName(shape.name);
  if (kind === "box") {
    const size = parseVector(shape.attributes.size, 3, `${label} box size`) as Vec3;
    if (size.some((value) => !(value > 0))) throw new UrdfImportError(`${label} box size must be positive.`);
    return { type: "box", size };
  }
  if (kind === "cylinder") {
    const radius = parseNumber(shape.attributes.radius, `${label} cylinder radius`);
    const length = parseNumber(shape.attributes.length, `${label} cylinder length`);
    if (!(radius > 0) || !(length > 0)) throw new UrdfImportError(`${label} cylinder radius and length must be positive.`);
    return { type: "cylinder", radius, length };
  }
  if (kind === "sphere") {
    throw new UrdfImportError(`Unsupported geometry <sphere> on link "${linkName}": Cirkitra imports box and cylinder primitives only.`);
  }
  if (kind === "mesh") {
    const filename = shape.attributes.filename?.trim();
    if (!filename) throw new UrdfImportError(`${label} on link "${linkName}" has a <mesh> without a filename.`);
    validateMeshReference(filename, context, label);
    return { type: "mesh", filename };
  }
  throw new UrdfImportError(`Unsupported geometry <${shape.name}> on link "${linkName}": Cirkitra imports box and cylinder primitives only.`);
}

interface GeometryOccurrence {
  element: XmlElement;
  name: string | undefined;
  origin: ParsedOrigin;
  geometry: GeometryInfo;
  material?: MaterialId;
}

function parseGeometryOccurrences(
  linkElement: XmlElement,
  linkName: string,
  tag: "visual" | "collision",
  materialMap: Map<string, MaterialId>,
  knownMaterials: Map<string, MaterialId>,
  context: ImportContext,
): GeometryOccurrence[] {
  return childElements(linkElement, tag).map((element, index) => {
    const label = `${tag}[${index}]`;
    const origin = parseOrigin(firstChild(element, "origin"), `${linkName} ${label}`);
    const geometry = parseGeometryInfo(firstChild(element, "geometry"), linkName, label, context);
    let material: MaterialId | undefined;
    if (tag === "visual") {
      const materialElement = firstChild(element, "material");
      material = resolveMaterialReference(
        materialElement?.attributes.name,
        materialElement,
        materialMap,
        knownMaterials,
        `${linkName} ${label}`,
      );
    }
    return { element, name: element.attributes.name, origin, geometry, material };
  });
}

function sanitizeId(value: string, fallbackPrefix: string, maxLength: number): string {
  let id = value.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  if (!id) id = fallbackPrefix;
  if (!/^[a-z]/.test(id)) id = `${fallbackPrefix}_${id}`;
  id = id.slice(0, maxLength).replace(/_+$/g, "");
  if (!/^[a-z]/.test(id)) id = `${fallbackPrefix}_${id.slice(0, Math.max(1, maxLength - fallbackPrefix.length - 1))}`;
  return id;
}

function uniqueId(base: string, used: Set<string>): string {
  let id = base;
  let suffix = 2;
  while (used.has(id)) {
    const tail = `_${suffix++}`;
    id = `${base.slice(0, Math.max(1, 48 - tail.length))}${tail}`;
  }
  used.add(id);
  return id;
}

function parseInertial(
  linkElement: XmlElement,
  linkName: string,
  warnings: string[],
): { massKg?: number; centerOfMass?: Vec3; inertiaDiagonalKgM2?: Vec3 } {
  const inertial = firstChild(linkElement, "inertial");
  if (!inertial) return {};
  const origin = parseOrigin(firstChild(inertial, "origin"), `${linkName} inertial origin`);
  if (origin.rpy.some((value) => Math.abs(value) > 1e-6)) {
    throw new UrdfImportError(`Rotated inertial frames are not supported on link "${linkName}". Use rpy="0 0 0" on the inertial origin.`);
  }
  const massElement = firstChild(inertial, "mass");
  const massKg = massElement
    ? parseNumber(massElement.attributes.value, `Link "${linkName}" inertial mass`)
    : undefined;
  if (massKg !== undefined && (!(massKg > 0) || massKg > ROBOTICS_LIMITS.maxMassKg)) {
    throw new UrdfImportError(`Link "${linkName}" inertial mass must be positive and at most ${ROBOTICS_LIMITS.maxMassKg} kg.`);
  }
  const inertiaElement = firstChild(inertial, "inertia");
  if (!inertiaElement) {
    if (massKg === undefined) return {};
    return { massKg, centerOfMass: origin.xyz };
  }
  const ixx = parseNumber(inertiaElement.attributes.ixx, `Link "${linkName}" inertia ixx`);
  const iyy = parseNumber(inertiaElement.attributes.iyy, `Link "${linkName}" inertia iyy`);
  const izz = parseNumber(inertiaElement.attributes.izz, `Link "${linkName}" inertia izz`);
  const ixy = parseOptionalNumber(inertiaElement.attributes.ixy, `Link "${linkName}" inertia ixy`) ?? 0;
  const ixz = parseOptionalNumber(inertiaElement.attributes.ixz, `Link "${linkName}" inertia ixz`) ?? 0;
  const iyz = parseOptionalNumber(inertiaElement.attributes.iyz, `Link "${linkName}" inertia iyz`) ?? 0;
  if (!(ixx > 0) || !(iyy > 0) || !(izz > 0)) {
    throw new UrdfImportError(`Link "${linkName}" inertia diagonal values must be positive.`);
  }
  const diagonalScale = Math.max(ixx, iyy, izz);
  if (Math.max(Math.abs(ixy), Math.abs(ixz), Math.abs(iyz)) > diagonalScale * 1e-6) {
    addWarning(warnings, `Link "${linkName}" has off-diagonal inertia; Cirkitra preserved the diagonal inertia only.`);
  }
  if (massKg === undefined) {
    throw new UrdfImportError(`Link "${linkName}" has inertia but no inertial mass.`);
  }
  return { massKg, centerOfMass: origin.xyz, inertiaDiagonalKgM2: [ixx, iyy, izz] };
}

function partFromGeometry(
  occurrence: GeometryOccurrence,
  material: MaterialId,
  linkName: string,
): RobotPart {
  if (occurrence.geometry.type === "mesh") {
    throw new UrdfImportError(`Link "${linkName}" uses mesh-only geometry, which cannot be converted into Cirkitra mechanical parts. Provide box or cylinder collision geometry.`);
  }
  const rotationDeg = rotationDegFromRpy(occurrence.origin.rpy);
  const common = {
    origin: occurrence.origin.xyz,
    ...(rotationDeg ? { rotationDeg } : {}),
    material,
  };
  if (occurrence.geometry.type === "box") {
    return { kind: "plate", size: occurrence.geometry.size, ...common };
  }
  return { kind: "disc", radius: occurrence.geometry.radius, thickness: occurrence.geometry.length, ...common };
}

function parseActuatorMetadata(raw: unknown, jointName: string, warnings: string[]): RobotJointActuator | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const componentId = typeof value.componentId === "string" ? value.componentId.trim() : "";
  const direction = value.direction;
  const offsetDeg = value.offsetDeg;
  const servoModel = value.servoModel;
  const validModel = servoModel === undefined || (typeof servoModel === "string" && isServoModelId(servoModel));
  const maxTorqueNm = value.maxTorqueNm;
  const maxSpeedDegPerSec = value.maxSpeedDegPerSec;
  const validOptionalNumber = (candidate: unknown, max: number) =>
    candidate === undefined || (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0 && candidate <= max);
  const valid = /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(componentId)
    && componentId.length <= ROBOTICS_LIMITS.maxComponentIdLength
    && (direction === 1 || direction === -1)
    && typeof offsetDeg === "number" && Number.isFinite(offsetDeg) && Math.abs(offsetDeg) <= ROBOTICS_LIMITS.maxOffsetDeg
    && validModel
    && validOptionalNumber(maxTorqueNm, ROBOTICS_LIMITS.maxTorqueNm)
    && validOptionalNumber(maxSpeedDegPerSec, ROBOTICS_LIMITS.maxSpeedDegPerSec);
  if (!valid) {
    addWarning(warnings, `Ignored invalid Cirkitra actuator metadata for joint "${jointName}".`);
    return undefined;
  }
  return {
    componentId,
    direction: direction as 1 | -1,
    offsetDeg: offsetDeg as number,
    ...(servoModel !== undefined ? { servoModel: servoModel as RobotJointActuator["servoModel"] } : {}),
    ...(typeof maxTorqueNm === "number" ? { maxTorqueNm } : {}),
    ...(typeof maxSpeedDegPerSec === "number" ? { maxSpeedDegPerSec } : {}),
  };
}

function groundImportedRobot(robot: RoboticsProject, warnings: string[]): void {
  const childIds = new Set(robot.joints.map((joint) => joint.childLinkId));
  const roots = robot.links.filter((link) => !childIds.has(link.id));
  if (roots.length !== 1) return;
  const root = roots[0]!;
  const bounds = linkAabb(root, robot.meshAssets);
  const delta = -bounds.min[2];
  if (Math.abs(delta) <= ROBOTICS_LIMITS.groundToleranceMeters) return;
  for (const part of root.parts) {
    const origin = part.origin ?? [0, 0, 0];
    part.origin = [origin[0], origin[1], origin[2] + delta];
  }
  if (root.centerOfMass) {
    root.centerOfMass = [root.centerOfMass[0], root.centerOfMass[1], root.centerOfMass[2] + delta];
  }
  for (const joint of robot.joints) {
    if (joint.parentLinkId !== root.id) continue;
    joint.origin = [joint.origin[0], joint.origin[1], joint.origin[2] + delta];
  }
  addWarning(warnings, `Rebased imported robot by ${delta.toFixed(3)} m vertically so the root link rests on the ground plane.`);
}

/** Parse URDF XML into a validated, compilable Cirkitra robot model. */
export function parseUrdfRobot(source: string, context: ImportContext = { warnings: [] }): UrdfImportResult {
  let document: XmlElement;
  try {
    document = parseXml(source, MAX_URDF_XML_LENGTH);
  } catch (error) {
    if (error instanceof XmlParseError) throw new UrdfImportError(`Invalid URDF XML: ${error.message}`);
    throw error;
  }
  if (localName(document.name) !== "robot") {
    throw new UrdfImportError(`URDF root element must be <robot>, found <${document.name}>.`);
  }
  const warnings = context.warnings;
  const metadata: UrdfExportMetadata | null = parseUrdfMetadataComment(source);
  const sourceRobotName = document.attributes.name?.trim() || "Imported Robot";
  const robotName = (metadata?.name?.trim() || sourceRobotName).slice(0, ROBOTICS_LIMITS.maxNameLength);

  const knownMaterials = new Map<string, MaterialId>();
  const materialMap = new Map<string, MaterialId>();
  for (const element of childElements(document, "material")) {
    const name = element.attributes.name?.trim();
    if (!name) continue;
    if (isMaterialId(name)) knownMaterials.set(name, name);
    else if (isMaterialId(name.toLowerCase())) knownMaterials.set(name, name.toLowerCase() as MaterialId);
    const mapped = parseMaterialColor(element, `Top-level material "${name}"`);
    if (mapped) materialMap.set(name, mapped);
  }

  const linkElements = childElements(document, "link");
  if (linkElements.length === 0) throw new UrdfImportError("URDF has no <link> elements.");
  if (linkElements.length > ROBOTICS_LIMITS.maxLinks) {
    throw new UrdfImportError(`URDF has ${linkElements.length} links; Cirkitra supports at most ${ROBOTICS_LIMITS.maxLinks}.`);
  }

  const linkIdByUrdfName = new Map<string, string>();
  const usedLinkIds = new Set<string>();
  const linkElementsByName = new Map<string, XmlElement>();
  for (const linkElement of linkElements) {
    const name = linkElement.attributes.name?.trim();
    if (!name) throw new UrdfImportError("Every URDF <link> needs a name attribute.");
    if (linkElementsByName.has(name)) throw new UrdfImportError(`Duplicate URDF link name "${name}".`);
    linkElementsByName.set(name, linkElement);
    const rawId = sanitizeId(name, "link", ROBOTICS_LIMITS.maxIdLength);
    const id = uniqueId(rawId, usedLinkIds);
    linkIdByUrdfName.set(name, id);
  }

  const links: RobotLink[] = [];
  const meshAssets: Record<string, RobotMeshAsset> = {};
  const meshAssetByPath = new Map<string, { assetId: string; asset: RobotMeshAsset }>();
  for (const [urdfLinkName, linkElement] of linkElementsByName) {
    const visuals = parseGeometryOccurrences(linkElement, urdfLinkName, "visual", materialMap, knownMaterials, context);
    const collisions = parseGeometryOccurrences(linkElement, urdfLinkName, "collision", materialMap, knownMaterials, context);

    const primitiveCollisions = collisions.filter((occurrence) => occurrence.geometry.type !== "mesh");
    const primitiveVisuals = visuals.filter((occurrence) => occurrence.geometry.type !== "mesh");
    const meshCollisions = collisions.filter((occurrence) => occurrence.geometry.type === "mesh");
    const meshVisuals = visuals.filter((occurrence) => occurrence.geometry.type === "mesh");
    const hasMeshEntries = context.meshEntries !== undefined && context.meshEntries.size > 0;
    // Prefer explicit mesh collisions (round-trips mesh parts). Primitive
    // collisions win over visual-only meshes (round-trips Cirkitra primitives,
    // whose visuals are generated STL previews). Mesh-only visuals import as
    // mesh parts when archive meshes are available.
    const meshOccurrences = meshCollisions.length > 0
      ? meshCollisions
      : (primitiveCollisions.length === 0 && primitiveVisuals.length === 0 ? meshVisuals : []);
    const useMesh = meshOccurrences.length > 0 && hasMeshEntries;
    const sourceOccurrences = useMesh
      ? meshOccurrences
      : (primitiveCollisions.length > 0 ? primitiveCollisions : primitiveVisuals);
    if (sourceOccurrences.length === 0) {
      if (meshOccurrences.length > 0) {
        throw new UrdfImportError(`Link "${urdfLinkName}" uses mesh-only geometry but no mesh files were provided in the archive. Import a URDF zip package containing the referenced meshes.`);
      }
      throw new UrdfImportError(`Link "${urdfLinkName}" has no visual or collision geometry.`);
    }

    const visualByName = new Map<string, GeometryOccurrence>();
    for (const visual of visuals) if (visual.name) visualByName.set(visual.name, visual);
    const visualByIndex = visuals;
    const parts: RobotPart[] = [];
    sourceOccurrences.forEach((occurrence, index) => {
      let material = occurrence.material;
      if (!material) {
        const namedVisual = occurrence.name ? visualByName.get(occurrence.name) : undefined;
        const partMatch = /^part_(\d+)(?:_|$)/.exec(occurrence.name ?? "");
        const matchingVisual = partMatch ? visualByName.get(`part_${partMatch[1]}`) : undefined;
        material = namedVisual?.material
          ?? matchingVisual?.material
          ?? visualByIndex[index]?.material
          ?? "aluminum";
      }
      if (useMesh && occurrence.geometry.type === "mesh") {
        const entryPath = resolveMeshEntryPath(occurrence.geometry.filename, context);
        if (!entryPath) throw new UrdfImportError(`Link "${urdfLinkName}" references mesh "${occurrence.geometry.filename}", which is not present in the archive.`);
        let cached = meshAssetByPath.get(entryPath);
        if (!cached) {
          const extension = entryPath.toLowerCase().split(".").pop() ?? "";
          if (extension === "step" || extension === "stp") {
            throw new UrdfImportError(`Mesh "${entryPath}" is a STEP file; URDF archives must embed STL, OBJ, or GLB meshes. Convert STEP separately with importStepFile.`);
          }
          const bytes = context.meshEntries!.get(entryPath)!;
          let imported;
          try {
            imported = importMeshFile(entryPath, bytes);
          } catch (error) {
            throw new UrdfImportError(`Link "${urdfLinkName}" mesh "${entryPath}" could not be imported: ${error instanceof Error ? error.message : String(error)}`);
          }
          const baseId = sanitizeId(imported.asset.id || "mesh", "mesh", ROBOTICS_LIMITS.maxIdLength);
          let assetId = baseId;
          let suffix = 2;
          while (meshAssets[assetId]) assetId = `${baseId.slice(0, 40)}_${suffix++}`;
          const asset: RobotMeshAsset = { ...imported.asset, id: assetId };
          meshAssets[assetId] = asset;
          cached = { assetId, asset };
          meshAssetByPath.set(entryPath, cached);
        }
        const rotationDeg = rotationDegFromRpy(occurrence.origin.rpy);
        parts.push(buildMeshPartFromAsset(cached.asset, {
          assetId: cached.assetId,
          origin: occurrence.origin.xyz,
          ...(rotationDeg ? { rotationDeg } : {}),
          material,
        }));
        return;
      }
      parts.push(partFromGeometry(occurrence, material, urdfLinkName));
    });

    const inertial = parseInertial(linkElement, urdfLinkName, warnings);
    const link: RobotLink = {
      id: linkIdByUrdfName.get(urdfLinkName)!,
      name: urdfLinkName.slice(0, ROBOTICS_LIMITS.maxLinkNameLength),
      parts,
      ...(inertial.massKg !== undefined ? { massKg: inertial.massKg } : {}),
      ...(inertial.centerOfMass !== undefined ? { centerOfMass: inertial.centerOfMass } : {}),
      ...(inertial.inertiaDiagonalKgM2 !== undefined ? { inertiaDiagonalKgM2: inertial.inertiaDiagonalKgM2 } : {}),
    };
    links.push(link);
  }

  const jointElements = childElements(document, "joint");
  if (jointElements.length > ROBOTICS_LIMITS.maxJoints) {
    throw new UrdfImportError(`URDF has ${jointElements.length} joints; Cirkitra supports at most ${ROBOTICS_LIMITS.maxJoints}.`);
  }
  const usedJointIds = new Set<string>();
  const joints: RobotJoint[] = [];
  for (const jointElement of jointElements) {
    const urdfJointName = jointElement.attributes.name?.trim();
    if (!urdfJointName) throw new UrdfImportError("Every URDF <joint> needs a name attribute.");
    const type = jointElement.attributes.type?.trim();
    if (type !== "revolute") {
      throw new UrdfImportError(`Unsupported URDF joint type "${type ?? "(missing)"}" on joint "${urdfJointName}": Cirkitra imports revolute joints only.`);
    }
    if (firstChild(jointElement, "mimic")) {
      throw new UrdfImportError(`Mimic joints are not supported (joint "${urdfJointName}").`);
    }
    const parentUrdfName = firstChild(jointElement, "parent")?.attributes.link?.trim();
    const childUrdfName = firstChild(jointElement, "child")?.attributes.link?.trim();
    if (!parentUrdfName || !childUrdfName) throw new UrdfImportError(`Joint "${urdfJointName}" must define parent and child links.`);
    const parentLinkId = linkIdByUrdfName.get(parentUrdfName);
    const childLinkId = linkIdByUrdfName.get(childUrdfName);
    if (!parentLinkId) throw new UrdfImportError(`Joint "${urdfJointName}" references unknown parent link "${parentUrdfName}".`);
    if (!childLinkId) throw new UrdfImportError(`Joint "${urdfJointName}" references unknown child link "${childUrdfName}".`);

    const origin = parseOrigin(firstChild(jointElement, "origin"), `Joint "${urdfJointName}" origin`);
    if (origin.rpy.some((value) => Math.abs(value) > 1e-6)) {
      throw new UrdfImportError(`Rotated joint origins are not supported (joint "${urdfJointName}" has non-zero rpy).`);
    }
    const axisElement = firstChild(jointElement, "axis");
    const rawAxis = parseVector(axisElement?.attributes.xyz, 3, `Joint "${urdfJointName}" axis xyz`, [1, 0, 0]);
    const axisLength = Math.hypot(rawAxis[0]!, rawAxis[1]!, rawAxis[2]!);
    if (!(axisLength > 0)) throw new UrdfImportError(`Joint "${urdfJointName}" axis must be non-zero.`);
    const axis: Vec3 = [rawAxis[0]! / axisLength, rawAxis[1]! / axisLength, rawAxis[2]! / axisLength];

    const limitElement = firstChild(jointElement, "limit");
    if (!limitElement) throw new UrdfImportError(`Revolute joint "${urdfJointName}" must define a <limit lower="..." upper="..."/> element in radians.`);
    const lowerRad = parseNumber(limitElement.attributes.lower, `Joint "${urdfJointName}" limit lower`);
    const upperRad = parseNumber(limitElement.attributes.upper, `Joint "${urdfJointName}" limit upper`);
    if (!(upperRad > lowerRad)) throw new UrdfImportError(`Joint "${urdfJointName}" limit upper must be greater than lower.`);
    const minDeg = radiansToDegrees(lowerRad);
    const maxDeg = radiansToDegrees(upperRad);
    if (minDeg < ROBOTICS_LIMITS.minLimitDeg || maxDeg > ROBOTICS_LIMITS.maxLimitDeg) {
      throw new UrdfImportError(`Joint "${urdfJointName}" limits [${minDeg.toFixed(1)}°, ${maxDeg.toFixed(1)}°] are outside Cirkitra's ±360° range.`);
    }
    if (maxDeg - minDeg > ROBOTICS_LIMITS.maxLimitSpanDeg + 1e-6) {
      throw new UrdfImportError(`Joint "${urdfJointName}" limit span exceeds ${ROBOTICS_LIMITS.maxLimitSpanDeg}°.`);
    }

    const metadataHome = metadata?.homeDeg?.[urdfJointName];
    let homeDeg: number;
    if (typeof metadataHome === "number" && Number.isFinite(metadataHome)) {
      homeDeg = clampNumber(metadataHome, minDeg, maxDeg);
      if (Math.abs(homeDeg - metadataHome) > 1e-6) {
        addWarning(warnings, `Home angle for joint "${urdfJointName}" was clamped to its imported limits.`);
      }
    } else {
      homeDeg = clampNumber(0, minDeg, maxDeg);
    }

    const dynamics = firstChild(jointElement, "dynamics");
    const damping = parseOptionalNumber(dynamics?.attributes.damping, `Joint "${urdfJointName}" dynamics damping`);
    const friction = parseOptionalNumber(dynamics?.attributes.friction, `Joint "${urdfJointName}" dynamics friction`);
    if (damping !== undefined && (damping < 0 || damping > ROBOTICS_LIMITS.maxDamping)) {
      throw new UrdfImportError(`Joint "${urdfJointName}" damping must be between 0 and ${ROBOTICS_LIMITS.maxDamping}.`);
    }
    if (friction !== undefined && (friction < 0 || friction > ROBOTICS_LIMITS.maxFrictionLoss)) {
      throw new UrdfImportError(`Joint "${urdfJointName}" friction must be between 0 and ${ROBOTICS_LIMITS.maxFrictionLoss}.`);
    }

    const id = uniqueId(sanitizeId(urdfJointName, "joint", ROBOTICS_LIMITS.maxIdLength), usedJointIds);
    const actuator = metadata?.actuators?.[urdfJointName] !== undefined
      ? parseActuatorMetadata(metadata.actuators[urdfJointName], urdfJointName, warnings)
      : undefined;
    joints.push({
      id,
      name: urdfJointName.slice(0, ROBOTICS_LIMITS.maxJointNameLength),
      type: "revolute",
      parentLinkId,
      childLinkId,
      origin: origin.xyz,
      axis,
      limits: { minDeg, maxDeg },
      homeDeg,
      ...(damping !== undefined ? { damping } : {}),
      ...(friction !== undefined ? { frictionLoss: friction } : {}),
      ...(actuator ? { actuator } : {}),
    });
  }

  const candidate: RoboticsProject = {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: robotName,
    links,
    joints,
    ...(Object.keys(meshAssets).length > 0 ? { meshAssets } : {}),
  };
  groundImportedRobot(candidate, warnings);

  const parsed = safeParseRoboticsProject(candidate);
  if (!parsed.success) {
    const details = parsed.issues.slice(0, 6).map((issue) => `${issue.path}: ${issue.message}`).join("; ");
    throw new UrdfImportError(`Imported robot failed Cirkitra validation: ${details}`);
  }
  try {
    compileRobotToMjcf(parsed.data);
  } catch (error) {
    throw new UrdfImportError(`Imported robot could not be compiled to MJCF: ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    robot: parsed.data,
    warnings,
    source: {
      robotName: sourceRobotName,
      linkCount: links.length,
      jointCount: joints.length,
    },
  };
}

/** Import a size-limited archive containing one URDF and its referenced meshes. */
export async function importUrdfZip(zipBytes: Uint8Array): Promise<UrdfImportResult> {
  if (zipBytes.length > MAX_URDF_ZIP_BYTES) {
    throw new UrdfImportError(`URDF archive is ${(zipBytes.length / 1024 / 1024).toFixed(1)} MiB; the limit is ${MAX_URDF_ZIP_BYTES / 1024 / 1024} MiB.`);
  }
  let entries: Map<string, Uint8Array>;
  try {
    entries = await readZip(zipBytes);
  } catch (error) {
    if (error instanceof ZipError) throw new UrdfImportError(`Invalid URDF archive: ${error.message}`);
    throw error;
  }
  const urdfPaths = [...entries.keys()].filter((path) => path.toLowerCase().endsWith(".urdf"));
  if (urdfPaths.length === 0) throw new UrdfImportError("URDF archive does not contain a .urdf file.");
  if (urdfPaths.length > 1) {
    throw new UrdfImportError(`URDF archive must contain exactly one .urdf file; found ${urdfPaths.length}.`);
  }
  const urdfPath = urdfPaths[0]!;
  const urdfBytes = entries.get(urdfPath)!;
  if (urdfBytes.length > MAX_URDF_XML_LENGTH) {
    throw new UrdfImportError(`URDF file is too large; the limit is ${MAX_URDF_XML_LENGTH} characters.`);
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(urdfBytes);
  } catch {
    throw new UrdfImportError("URDF file is not valid UTF-8.");
  }
  return parseUrdfRobot(source, { meshEntries: entries, urdfPath, warnings: [] });
}
