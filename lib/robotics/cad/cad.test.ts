import assert from "node:assert/strict";
import test from "node:test";

import { ARM_3DOF, QUADRUPED_MICRO_8DOF } from "../fixtures.ts";
import { MATERIALS } from "../materials.ts";
import { buildRobotCadPackage } from "./robot-cad.ts";
import { CAD_CATALOG } from "./catalog.ts";
import { buildLinkBeam, buildServoMountPlate } from "./templates.ts";
import { POST } from "../../../app/api/robot/cad/route.ts";

test("SG90 CAD template produces exact B-rep geometry, STEP/STL exports, and mass", async () => {
  const result = await buildServoMountPlate({ servoModel: "sg90" });
  const servo = CAD_CATALOG.servos.sg90;
  const expectedVolume = result.widthMm * result.depthMm * result.thicknessMm
    - 2 * Math.PI * (result.holeDiameterMm / 2) ** 2 * result.thicknessMm;
  assert.ok(Math.abs(result.volumeMm3 - expectedVolume) < 0.01, `volume ${result.volumeMm3} vs ${expectedVolume}`);
  assert.equal(result.holeSpacingMm, servo.mountingHoleSpacingMm);
  assert.equal(result.holeDiameterMm, servo.mountingHoleClearanceMm);
  assert.ok(result.massKg > 0);
  assert.ok(Math.abs(result.massKg - (result.volumeMm3 * 1e-9) * MATERIALS.plastic.densityKgM3) < 1e-9);
  assert.ok(result.stepText.startsWith("ISO-10303-21;"));
  assert.ok(result.stepText.includes("servo_mount_sg90"));
  assert.ok(result.stlBytes.byteLength > 80);
  assert.ok(Math.abs(result.centerOfMassMm[0]) < 1e-6 && Math.abs(result.centerOfMassMm[1]) < 1e-6);
});

test("parametric link template exports valid STEP and STL", async () => {
  const link = await buildLinkBeam({ lengthMm: 60, widthMm: 12, thicknessMm: 4, material: "plastic" });
  assert.ok(link.volumeMm3 > 0);
  assert.ok(link.massKg > 0);
  assert.ok(link.stepText.startsWith("ISO-10303-21;"));
  assert.ok(link.stlBytes.byteLength > 80);
  assert.ok(Math.abs(link.centerOfMassMm[0]) < 1e-6);
});

test("robot CAD package derives B-rep parts, mass, COM, STEP, STL, and BOM from the robot model", async () => {
  const robot = structuredClone(QUADRUPED_MICRO_8DOF);
  const result = await buildRobotCadPackage(robot);
  const expectedParts = robot.links.reduce((sum, link) => sum + link.parts.length, 0);
  assert.equal(result.partCount, expectedParts);
  assert.equal(result.manifest.parts.length, expectedParts);
  assert.equal(result.manifest.engine, "brepjs/occt-wasm");
  assert.equal(result.manifest.units, "mm");
  assert.ok(result.manifest.totalMassKg > 0.2 && result.manifest.totalMassKg < 1.5, `mass ${result.manifest.totalMassKg}`);
  assert.ok(result.manifest.massDifferenceKg < 1e-4, `CAD mass differs from model by ${result.manifest.massDifferenceKg}`);
  assert.ok(result.manifest.centerOfMassMm.every(Number.isFinite));
  assert.ok(result.stepText.startsWith("ISO-10303-21;"));
  assert.ok(result.stepText.includes("part_001"));
  assert.match(result.bomCsv, /part_id,link,name,kind,material/);
  assert.equal(result.zipBytes[0], 0x50);
  assert.equal(result.zipBytes[1], 0x4b);
  assert.ok(result.manifest.notes.some((note) => /exact B-rep solid volume/i.test(note)));
});

test("robot CAD package handles multi-part articulated arms and the CAD API returns a zip", async () => {
  const robot = structuredClone(ARM_3DOF);
  const direct = await buildRobotCadPackage(robot);
  assert.equal(direct.manifest.partCount, robot.links.reduce((sum, link) => sum + link.parts.length, 0));
  assert.ok(direct.manifest.totalMassKg > 0);

  const response = await POST(new Request("http://localhost/api/robot/cad", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ robot }),
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/zip");
  assert.equal(response.headers.get("x-cirkitra-cad-engine"), "brepjs/occt-wasm");
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);

  const invalid = await POST(new Request("http://localhost/api/robot/cad", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ robot: { schemaVersion: 1, name: "broken" } }),
  }));
  assert.equal(invalid.status, 400);
});
