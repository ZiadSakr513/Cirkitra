"use client";

import { useRef, useState, type ChangeEvent, type FocusEvent } from "react";

import { compileRobotToMjcf } from "../lib/robotics/compiler.ts";
import type { InspectorChangeResult } from "../lib/robotics/inspector.ts";
import {
  commitAddSensor,
  commitJointDamping,
  commitJointHome,
  commitJointLimits,
  commitLinkFriction,
  commitLinkMass,
  commitLinkMaterial,
  commitRemoveSensor,
  commitServoMaxSpeed,
  commitServoMaxTorque,
  commitServoModel,
  commonLinkMaterial,
  effectiveJointDamping,
  effectiveJointServoSpec,
  effectiveLinkFriction,
  effectiveLinkMassKg,
  jointServoModel,
} from "../lib/robotics/inspector.ts";
import { MATERIAL_IDS, MATERIALS } from "../lib/robotics/materials.ts";
import { buildMeshProjectFromAsset, MESH_LIMITS } from "../lib/robotics/mesh.ts";
import { jointHomeValue, jointLimits, type RoboticsProject } from "../lib/robotics/schema.ts";
import { importMeshAssetFile } from "./robot-mesh-import.ts";
import { SERVO_MODEL_IDS, SERVO_SPECS } from "../lib/robotics/servos.ts";
import { exportRobotUrdfZip, exportRos2Package, robotSlug } from "../lib/robotics/urdf.ts";
import { exportRoboticsSceneBundle } from "../lib/robotics/scene-export.ts";
import type { RoboticsScene } from "../lib/robotics/scene.ts";
import { importUrdfZip, MAX_URDF_ZIP_BYTES } from "../lib/robotics/urdf-import.ts";

export interface RobotSensorComponentOption {
  id: string;
  label: string;
}

export interface RobotInspectorProps {
  model: RoboticsProject;
  onModelCommit?: (next: RoboticsProject) => void;
  /** Lifted to RobotViewport so import notices survive physics recompilation. */
  notice: string | null;
  onNotice: (notice: string | null) => void;
  /** Angle-sensor components available in the current circuit (AS5600). */
  sensorComponents?: readonly RobotSensorComponentOption[];
  /** Owning project scene for the combined scene export bundle. */
  scene?: RoboticsScene | null;
}

function formatNumber(value: number): string {
  const rounded = Number(value.toPrecision(6));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function downloadFile(filename: string, bytes: BlobPart, type: string): void {
  const blob = new Blob([bytes], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function downloadText(filename: string, text: string, type: string): void {
  downloadFile(filename, text, type);
}

function bytesForDownload(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function RobotInspector({ model, onModelCommit, notice, onNotice, sensorComponents = [], scene = null }: RobotInspectorProps) {
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importingMesh, setImportingMesh] = useState(false);
  const [exportingCad, setExportingCad] = useState(false);
  const [selectedSensorJoint, setSelectedSensorJoint] = useState("");
  const [selectedSensorComponent, setSelectedSensorComponent] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const meshInputRef = useRef<HTMLInputElement | null>(null);
  const setNotice = onNotice;
  const sensorBindings = model.sensors ?? [];
  const availableSensorJoints = model.joints.filter((joint) => !sensorBindings.some((sensor) => sensor.jointId === joint.id));
  const availableSensorComponents = sensorComponents.filter((component) => !sensorBindings.some((sensor) => sensor.componentId === component.id));
  const effectiveSensorJoint = availableSensorJoints.some((joint) => joint.id === selectedSensorJoint)
    ? selectedSensorJoint
    : availableSensorJoints[0]?.id ?? "";
  const effectiveSensorComponent = availableSensorComponents.some((component) => component.id === selectedSensorComponent)
    ? selectedSensorComponent
    : availableSensorComponents[0]?.id ?? "";

  const applyChange = (result: InspectorChangeResult): boolean => {
    if (!result.ok) {
      setError(result.error);
      setNotice(null);
      return false;
    }
    setError(null);
    if (result.changed) onModelCommit?.(result.robot);
    return true;
  };

  const handleNumberBlur = (
    event: FocusEvent<HTMLInputElement>,
    currentDisplay: string,
    commit: (raw: string) => InspectorChangeResult,
  ) => {
    const raw = event.currentTarget.value.trim();
    const result = commit(raw);
    setError(result.ok ? null : result.error);
    if (!result.ok) {
      setNotice(null);
      event.currentTarget.value = currentDisplay;
      return;
    }
    if (result.changed) onModelCommit?.(result.robot);
    else event.currentTarget.value = currentDisplay;
  };

  const handleExportMjcf = () => {
    try {
      const compiled = compileRobotToMjcf(model);
      const filename = `${robotSlug(model.name)}.xml`;
      downloadText(filename, compiled.xml, "application/xml");
      setError(null);
      setNotice(`Exported ${filename} (${compiled.metadata.bodies.length} links, ${compiled.metadata.joints.length} joints).`);
    } catch (caught) {
      setNotice(null);
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const handleExportUrdf = () => {
    try {
      const zip = exportRobotUrdfZip(model);
      const filename = `${robotSlug(model.name)}-urdf.zip`;
      downloadFile(filename, bytesForDownload(zip), "application/zip");
      setError(null);
      setNotice(`Exported ${filename} with URDF and generated meshes.`);
    } catch (caught) {
      setNotice(null);
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const handleExportRos2 = () => {
    try {
      const ros = exportRos2Package(model);
      const filename = `${ros.packageName}.zip`;
      downloadFile(filename, bytesForDownload(ros.zip), "application/zip");
      setError(null);
      setNotice(`Exported ${filename} (ROS 2 description package).`);
    } catch (caught) {
      setNotice(null);
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const handleExportScene = () => {
    if (!scene) return;
    try {
      const bundle = exportRoboticsSceneBundle(scene);
      downloadFile(bundle.fileName, bytesForDownload(bundle.zip), "application/zip");
      setError(null);
      setNotice(`Exported ${bundle.fileName} (${bundle.robotIds.length} robot URDF + ROS 2 bundles).`);
    } catch (caught) {
      setNotice(null);
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const handleExportCad = async () => {
    setExportingCad(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/robot/cad", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ robot: model }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string; details?: string[] } | null;
        const detail = payload?.details?.length ? ` ${payload.details.join(" ")}` : "";
        throw new Error(`${payload?.error ?? "CAD export failed."}${detail}`);
      }
      const blob = await response.blob();
      const filename = `${robotSlug(model.name)}-cad.zip`;
      downloadFile(filename, blob, "application/zip");
      const partCount = response.headers.get("X-Cirkitra-Cad-Parts");
      const mass = response.headers.get("X-Cirkitra-Cad-Mass-Kg");
      setNotice(`Exported ${filename} (STEP assembly, per-part STL, BOM${partCount ? `, ${partCount} parts` : ""}${mass ? `, ${mass} kg` : ""}).`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setExportingCad(false);
    }
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!onModelCommit) {
      setError("This robot is read-only, so URDF import is disabled.");
      return;
    }
    if (file.size > MAX_URDF_ZIP_BYTES) {
      setNotice(null);
      setError(`URDF archive is too large (${(file.size / 1024 / 1024).toFixed(1)} MiB); the limit is ${MAX_URDF_ZIP_BYTES / 1024 / 1024} MiB.`);
      return;
    }
    setImporting(true);
    setError(null);
    setNotice(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const imported = await importUrdfZip(bytes);
      onModelCommit(imported.robot);
      const warningSuffix = imported.warnings.length ? ` ${imported.warnings.slice(0, 2).join(" ")}` : "";
      setNotice(`Imported ${imported.robot.name} (${imported.robot.links.length} links, ${imported.robot.joints.length} joints).${warningSuffix}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setImporting(false);
    }
  };

  const handleImportMeshFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!onModelCommit) {
      setError("This robot is read-only, so mesh import is disabled.");
      return;
    }
    if (file.size > MESH_LIMITS.maxFileBytes) {
      setNotice(null);
      setError(`Mesh file is too large (${(file.size / 1024 / 1024).toFixed(1)} MiB); the limit is ${MESH_LIMITS.maxFileBytes / 1024 / 1024} MiB.`);
      return;
    }
    setImportingMesh(true);
    setError(null);
    setNotice(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const asset = await importMeshAssetFile(file.name, bytes);
      const built = buildMeshProjectFromAsset(asset);
      onModelCommit(built.robot);
      setNotice(`Imported ${file.name} as a ${asset.format.toUpperCase()} mesh robot (${asset.triangleCount} triangles).`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setImportingMesh(false);
    }
  };

  const editable = Boolean(onModelCommit);

  return (
    <div className="robot-inspector" data-robot-inspector="true">
      {error && <p className="robot-inspector-error" role="alert">{error}</p>}
      {notice && <p className="robot-inspector-status" role="status">{notice}</p>}

      <section className="robot-inspector-section" aria-label="Link properties">
        <p className="robot-settings-heading">Links</p>
        {model.links.map((link) => {
          const effectiveMass = effectiveLinkMassKg(link, model.meshAssets);
          const effectiveFriction = effectiveLinkFriction(link, model.meshAssets);
          const commonMaterial = commonLinkMaterial(link);
          const massDisplay = formatNumber(effectiveMass);
          const frictionDisplay = formatNumber(effectiveFriction);
          return (
            <div key={link.id} className="robot-inspector-card" data-inspector-link={link.id}>
              <h4 className="robot-inspector-card-title">{link.name}</h4>
              <div className="robot-inspector-grid">
                <label className="robot-inspector-field robot-inspector-field--full">
                  <span>Material</span>
                  <select
                    aria-label={`${link.name} material`}
                    value={commonMaterial ?? ""}
                    disabled={!editable}
                    onChange={(event) => {
                      if (event.currentTarget.value) applyChange(commitLinkMaterial(model, link.id, event.currentTarget.value));
                    }}
                  >
                    {!commonMaterial && <option value="" disabled>Mixed</option>}
                    {MATERIAL_IDS.map((material) => (
                      <option key={material} value={material}>{MATERIALS[material].label}</option>
                    ))}
                  </select>
                </label>
                <label className="robot-inspector-field">
                  <span>Mass (kg)</span>
                  <input
                    key={`${link.id}-mass-${massDisplay}`}
                    type="number"
                    min={0.0001}
                    max={50}
                    step="any"
                    defaultValue={massDisplay}
                    placeholder={massDisplay}
                    title={`Effective mass: ${massDisplay} kg. Leave blank to reset to derived mass.`}
                    disabled={!editable}
                    aria-label={`${link.name} mass in kilograms`}
                    onBlur={(event) => handleNumberBlur(event, massDisplay, (raw) =>
                      commitLinkMass(model, link.id, raw === "" ? null : Number(raw)))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                  />
                </label>
                <label className="robot-inspector-field">
                  <span>Friction</span>
                  <input
                    key={`${link.id}-friction-${frictionDisplay}`}
                    type="number"
                    min={0}
                    max={5}
                    step="any"
                    defaultValue={frictionDisplay}
                    placeholder={frictionDisplay}
                    title={`Effective friction: ${frictionDisplay}. Leave blank to reset to derived friction.`}
                    disabled={!editable}
                    aria-label={`${link.name} friction coefficient`}
                    onBlur={(event) => handleNumberBlur(event, frictionDisplay, (raw) =>
                      commitLinkFriction(model, link.id, raw === "" ? null : Number(raw)))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                  />
                </label>
              </div>
            </div>
          );
        })}
      </section>

      <section className="robot-inspector-section" aria-label="Joint properties">
        <p className="robot-settings-heading">Joints</p>
        {model.joints.length === 0 && <p className="robot-settings-note">Static model — no articulated joints to tune.</p>}
        {model.joints.map((joint) => {
          const servoSpec = effectiveJointServoSpec(joint);
          const modelId = jointServoModel(joint);
          const damping = effectiveJointDamping(joint);
          const limits = jointLimits(joint);
          const isLinear = joint.type === "prismatic";
          const canEditAngularLimits = joint.type === "revolute";
          const minDisplay = limits ? formatNumber(limits.min) : "—";
          const maxDisplay = limits ? formatNumber(limits.max) : "—";
          const homeDisplay = formatNumber(jointHomeValue(joint));
          const dampingDisplay = formatNumber(damping);
          const torqueDisplay = formatNumber(servoSpec?.maxTorqueNm ?? 0);
          const speedDisplay = formatNumber(servoSpec?.noLoadSpeedDegPerSec ?? 0);
          return (
            <div key={joint.id} className="robot-inspector-card" data-inspector-joint={joint.id}>
              <h4 className="robot-inspector-card-title">{joint.name}</h4>
              <div className="robot-inspector-grid">
                <label className="robot-inspector-field">
                  <span>Min ({isLinear ? "m" : "°"})</span>
                  <input
                    key={`${joint.id}-min-${minDisplay}`}
                    type="number"
                    min={isLinear ? -5 : -360}
                    max={isLinear ? 5 : 360}
                    step="any"
                    defaultValue={minDisplay}
                    disabled={!editable || !canEditAngularLimits}
                    aria-label={`${joint.name} ${isLinear ? "minimum limit in meters" : "minimum limit in degrees"}`}
                    onBlur={(event) => handleNumberBlur(event, minDisplay, (raw) =>
                      commitJointLimits(model, joint.id, raw === "" ? NaN : Number(raw), joint.type === "revolute" ? joint.limits.maxDeg : 0))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                  />
                </label>
                <label className="robot-inspector-field">
                  <span>Max ({isLinear ? "m" : "°"})</span>
                  <input
                    key={`${joint.id}-max-${maxDisplay}`}
                    type="number"
                    min={isLinear ? -5 : -360}
                    max={isLinear ? 5 : 360}
                    step="any"
                    defaultValue={maxDisplay}
                    disabled={!editable || !canEditAngularLimits}
                    aria-label={`${joint.name} ${isLinear ? "maximum limit in meters" : "maximum limit in degrees"}`}
                    onBlur={(event) => handleNumberBlur(event, maxDisplay, (raw) =>
                      commitJointLimits(model, joint.id, joint.type === "revolute" ? joint.limits.minDeg : 0, raw === "" ? NaN : Number(raw)))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                  />
                </label>
                <label className="robot-inspector-field">
                  <span>Home ({isLinear ? "m" : "°"})</span>
                  <input
                    key={`${joint.id}-home-${homeDisplay}`}
                    type="number"
                    min={isLinear ? -5 : -360}
                    max={isLinear ? 5 : 360}
                    step="any"
                    defaultValue={homeDisplay}
                    disabled={!editable || isLinear}
                    aria-label={`${joint.name} ${isLinear ? "home position in meters" : "home angle in degrees"}`}
                    onBlur={(event) => handleNumberBlur(event, homeDisplay, (raw) =>
                      commitJointHome(model, joint.id, raw === "" ? NaN : Number(raw)))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                  />
                </label>
                <label className="robot-inspector-field">
                  <span>Damping</span>
                  <input
                    key={`${joint.id}-damping-${dampingDisplay}`}
                    type="number"
                    min={0}
                    max={100}
                    step="any"
                    defaultValue={dampingDisplay}
                    placeholder={dampingDisplay}
                    title={`Effective damping: ${dampingDisplay}. Leave blank to reset to default.`}
                    disabled={!editable}
                    aria-label={`${joint.name} damping`}
                    onBlur={(event) => handleNumberBlur(event, dampingDisplay, (raw) =>
                      commitJointDamping(model, joint.id, raw === "" ? null : Number(raw)))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                  />
                </label>
                {servoSpec && (
                  <>
                    <label className="robot-inspector-field robot-inspector-field--full">
                      <span>Servo model</span>
                      <select
                        aria-label={`${joint.name} servo model`}
                        value={modelId}
                        disabled={!editable}
                        onChange={(event) => applyChange(commitServoModel(model, joint.id, event.currentTarget.value))}
                      >
                        {SERVO_MODEL_IDS.map((servoModel) => (
                          <option key={servoModel} value={servoModel}>
                            {SERVO_SPECS[servoModel].label} ({formatNumber(SERVO_SPECS[servoModel].maxTorqueNm)} N·m)
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="robot-inspector-field">
                      <span>Torque (N·m)</span>
                      <input
                        key={`${joint.id}-torque-${torqueDisplay}`}
                        type="number"
                        min={0.0001}
                        max={100}
                        step="any"
                        defaultValue={torqueDisplay}
                        placeholder={torqueDisplay}
                        title={`Max torque: ${torqueDisplay} N·m. Leave blank to reset to rated torque.`}
                        disabled={!editable}
                        aria-label={`${joint.name} max torque in newton meters`}
                        onBlur={(event) => handleNumberBlur(event, torqueDisplay, (raw) =>
                          commitServoMaxTorque(model, joint.id, raw === "" ? null : Number(raw)))}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.currentTarget.blur();
                        }}
                      />
                    </label>
                    <label className="robot-inspector-field">
                      <span>Speed (°/s)</span>
                      <input
                        key={`${joint.id}-speed-${speedDisplay}`}
                        type="number"
                        min={0.0001}
                        max={3600}
                        step="any"
                        defaultValue={speedDisplay}
                        placeholder={speedDisplay}
                        title={`No-load speed: ${speedDisplay} °/s. Leave blank to reset to rated speed.`}
                        disabled={!editable}
                        aria-label={`${joint.name} max speed in degrees per second`}
                        onBlur={(event) => handleNumberBlur(event, speedDisplay, (raw) =>
                          commitServoMaxSpeed(model, joint.id, raw === "" ? null : Number(raw)))}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.currentTarget.blur();
                        }}
                      />
                    </label>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </section>

      <section className="robot-inspector-section" aria-label="Joint feedback sensors">
        <p className="robot-settings-heading">Feedback</p>
        {sensorBindings.length === 0 && (
          <p className="robot-settings-note">No joint sensors bound. Add an AS5600 encoder in the schematic, then map it here for closed-loop sketches.</p>
        )}
        {sensorBindings.map((binding) => {
          const joint = model.joints.find((candidate) => candidate.id === binding.jointId);
          const sensor = sensorComponents.find((candidate) => candidate.id === binding.componentId);
          return (
            <div key={binding.jointId} className="robot-sensor-row" data-sensor-binding={binding.jointId}>
              <span title={`${joint?.name ?? binding.jointId} is read by ${sensor?.label ?? binding.componentId}`}>
                <strong>{joint?.name ?? binding.jointId}</strong>
                <small>{sensor?.label ?? binding.componentId}</small>
              </span>
              <button
                type="button"
                className="robot-inspector-action"
                disabled={!editable}
                aria-label={`Remove sensor from ${joint?.name ?? binding.jointId}`}
                onClick={() => {
                  const result = commitRemoveSensor(model, binding.jointId);
                  if (applyChange(result)) setNotice(`Removed feedback sensor from ${joint?.name ?? binding.jointId}.`);
                }}
              >
                Remove
              </button>
            </div>
          );
        })}
        {editable && availableSensorJoints.length > 0 && (
          <div className="robot-inspector-grid">
            <label className="robot-inspector-field">
              <span>Joint</span>
              <select
                aria-label="Feedback joint"
                value={effectiveSensorJoint}
                onChange={(event) => setSelectedSensorJoint(event.currentTarget.value)}
              >
                {availableSensorJoints.map((joint) => (
                  <option key={joint.id} value={joint.id}>{joint.name}</option>
                ))}
              </select>
            </label>
            <label className="robot-inspector-field">
              <span>Sensor</span>
              <select
                aria-label="Feedback sensor"
                value={effectiveSensorComponent}
                disabled={availableSensorComponents.length === 0}
                onChange={(event) => setSelectedSensorComponent(event.currentTarget.value)}
              >
                {availableSensorComponents.length === 0 && <option value="">No AS5600</option>}
                {availableSensorComponents.map((component) => (
                  <option key={component.id} value={component.id}>{component.label}</option>
                ))}
              </select>
            </label>
          </div>
        )}
        {editable && availableSensorJoints.length > 0 && (
          <button
            type="button"
            className="robot-inspector-action"
            disabled={!effectiveSensorJoint || !effectiveSensorComponent}
            onClick={() => {
              const result = commitAddSensor(model, effectiveSensorJoint, effectiveSensorComponent);
              if (!applyChange(result)) return;
              const joint = model.joints.find((candidate) => candidate.id === effectiveSensorJoint);
              const sensor = sensorComponents.find((candidate) => candidate.id === effectiveSensorComponent);
              setNotice(`Bound ${joint?.name ?? effectiveSensorJoint} to ${sensor?.label ?? effectiveSensorComponent}.`);
            }}
          >
            Bind sensor
          </button>
        )}
        {editable && sensorComponents.length === 0 && (
          <p className="robot-settings-note">Add an AS5600 magnetic encoder in the schematic and wire its OUT (or I2C) pins to the board first.</p>
        )}
      </section>

      <section className="robot-inspector-section" aria-label="Robot export and import">
        <p className="robot-settings-heading">Export / import</p>
        <div className="robot-inspector-actions">
          <button type="button" className="robot-inspector-action" onClick={handleExportMjcf}>Download MJCF</button>
          <button type="button" className="robot-inspector-action" onClick={handleExportUrdf}>Download URDF (.zip)</button>
          <button type="button" className="robot-inspector-action" onClick={handleExportCad} disabled={exportingCad}>
            {exportingCad ? "Building CAD..." : "Download CAD package (.zip)"}
          </button>
          <button type="button" className="robot-inspector-action" onClick={handleExportRos2}>Download ROS 2 package (.zip)</button>
          {scene && (
            <button type="button" className="robot-inspector-action" onClick={handleExportScene}>
              Download scene bundle (.zip)
            </button>
          )}
          <button
            type="button"
            className="robot-inspector-action"
            disabled={!editable || importing}
            onClick={() => fileInputRef.current?.click()}
          >
            {importing ? "Importing URDF…" : "Import URDF (.zip)"}
          </button>
          <input
            ref={fileInputRef}
            className="robot-import-input"
            type="file"
            accept=".zip,application/zip"
            aria-label="Import URDF archive ZIP file"
            disabled={!editable || importing}
            onChange={(event) => { void handleImportFile(event); }}
          />
          <button
            type="button"
            className="robot-inspector-action"
            disabled={!editable || importingMesh}
            onClick={() => meshInputRef.current?.click()}
          >
            {importingMesh ? "Importing mesh..." : "Import mesh (STL/OBJ/GLB/STEP)"}
          </button>
          <input
            ref={meshInputRef}
            className="robot-import-input"
            type="file"
            accept=".stl,.obj,.glb,.step,.stp"
            aria-label="Import mesh or STEP file"
            disabled={!editable || importingMesh}
            onChange={(event) => { void handleImportMeshFile(event); }}
          />
        </div>
        <p className="robot-settings-note">
          Changes save as one Undo step, recompile physics, and reset the pose. Exports use the current robot model.
        </p>
      </section>
    </div>
  );
}

export default RobotInspector;
