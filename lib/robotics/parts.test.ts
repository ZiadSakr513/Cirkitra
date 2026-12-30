import assert from "node:assert/strict";
import test from "node:test";

import { ARM_3DOF, ARM_4DOF_GRIPPER, PAN_TILT_2DOF, VALID_ROBOT_FIXTURES } from "./fixtures.ts";
import {
  buildClevisJointModule,
  buildPart,
  buildSlewingRing,
  CHEEK_OFFSET,
  CHEEK_OUTER,
  CHEEK_THICKNESS,
  FORK_GAP,
  JOINT_CAP_OFFSET,
  JOINT_CAP_RADIUS,
  JOINT_DRUM_RADIUS,
  type PartPrimitive,
} from "./parts.ts";
import { MECHANICAL_PART_MATERIALS, ROBOTICS_LIMITS, type RobotPartMaterial } from "./schema.ts";

const MECHANICAL = new Set<RobotPartMaterial>(MECHANICAL_PART_MATERIALS);

function assertPrimitivesValid(primitives: PartPrimitive[], label: string) {
  assert.ok(primitives.length > 0, `${label}: expected primitives`);
  assert.ok(primitives.length <= 90, `${label}: unexpectedly many primitives (${primitives.length})`);
  for (const [index, primitive] of primitives.entries()) {
    assert.ok(
      MECHANICAL.has(primitive.material),
      `${label}[${index}] material ${primitive.material} must be a mechanical material`,
    );
    const walk = (value: unknown) => {
      if (typeof value === "number") assert.ok(Number.isFinite(value), `${label}[${index}] non-finite number`);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") Object.values(value).forEach(walk);
    };
    walk(primitive.params);
    if (primitive.position) walk(primitive.position);
    if (primitive.rotationDeg) walk(primitive.rotationDeg);
    if (primitive.params.size) {
      for (const dimension of primitive.params.size) assert.ok(dimension > 0, `${label}[${index}] non-positive box size`);
    }
    if (primitive.params.height !== undefined) assert.ok(primitive.params.height > 0, `${label}[${index}] height`);
    if (primitive.shape === "extrudedPlate") {
      assert.ok((primitive.params.outline?.length ?? 0) >= 3, `${label}[${index}] extruded plate needs a closed outline`);
      assert.ok((primitive.params.thickness ?? 0) > 0, `${label}[${index}] extruded plate thickness`);
      assert.ok((primitive.params.bevel ?? 0) >= 0, `${label}[${index}] bevel`);
    }
  }
}

test("every fixture hardware part builds finite, mechanical-material primitives deterministically", () => {
  for (const fixture of VALID_ROBOT_FIXTURES) {
    for (const link of fixture.links) {
      assert.ok(link.parts && link.parts.length > 0, `${fixture.name}.${link.id} has parts`);
      assert.ok(link.parts.length <= ROBOTICS_LIMITS.maxPartsPerLink, `${fixture.name}.${link.id} part count`);
      for (const [index, part] of link.parts.entries()) {
        const first = buildPart(part);
        const second = buildPart(part);
        assert.deepEqual(first, second, "builder must be deterministic");
        assertPrimitivesValid(first.primitives, `${fixture.name}.${link.id}.parts[${index}]`);
        assert.deepEqual(first.origin, part.origin);
        assert.deepEqual(first.rotationDeg, part.rotationDeg);
      }
    }
  }
});

test("fixture archetypes are purely mechanical: real through-hole plates, discs, clevis links, strut, bracket, gripper", () => {
  const kinds = new Set<string>();
  const materials = new Set<string>();
  for (const fixture of [PAN_TILT_2DOF, ARM_3DOF, ARM_4DOF_GRIPPER]) {
    for (const link of fixture.links) {
      for (const part of link.parts ?? []) {
        kinds.add(part.kind);
        if (part.material) materials.add(part.material);
      }
    }
  }
  for (const required of ["plate", "disc", "link", "strut", "bracket", "gripper", "standoff"]) {
    assert.ok(kinds.has(required), `expected archetypes to use ${required} parts`);
  }
  assert.equal(kinds.has("camera"), false, "no camera/electronics parts in mechanical fixtures");
  assert.equal(kinds.has("screw"), false, "no separate screw parts needed in the archetypes");
  for (const material of materials) {
    assert.ok(MECHANICAL.has(material as RobotPartMaterial), `fixture material ${material} must be mechanical`);
  }
  assert.ok(materials.has("rubber") && materials.has("brass"), "base uses rubber feet and brass standoffs");
  assert.ok(materials.has("plastic-dark"), "gripper body uses molded dark plastic");
});

test("base links are layered: rubber feet, bottom deck, brass standoffs, top deck and bearing ring", () => {
  for (const fixture of [PAN_TILT_2DOF, ARM_3DOF]) {
    const baseParts = fixture.links[0].parts ?? [];
    const feet = baseParts.filter((part) => part.kind === "standoff" && part.material === "rubber");
    const standoffs = baseParts.filter((part) => part.kind === "standoff" && part.material === "brass");
    const plates = baseParts.filter((part) => part.kind === "plate");
    const rings = baseParts.filter((part) => part.kind === "disc");
    assert.equal(feet.length, 4, `${fixture.name}: four rubber feet`);
    assert.equal(standoffs.length, 4, `${fixture.name}: four brass standoffs`);
    assert.equal(plates.length, 2, `${fixture.name}: bottom and top decks`);
    assert.equal(rings.length, 1, `${fixture.name}: static bearing ring`);
    // Grounded: feet sit on z=0, decks stack above them, ring tops out at the yaw joint.
    for (const foot of feet) assert.equal(foot.origin?.[2], 0);
    const yaw = fixture.joints.find((joint) => joint.axis[2] === 1)!;
    const ring = rings[0] as Extract<(typeof rings)[number], { kind: "disc" }>;
    assert.ok(Math.abs((ring.origin?.[2] ?? 0) + (ring.thickness ?? 0.006) / 2 - yaw.origin[2]) < 1e-9);
  }
});

test("plate builder cuts real through-holes/slots into a beveled extruded profile", () => {
  const none = buildPart({ kind: "plate", size: [0.12, 0.12, 0.008], holes: "none" }).primitives;
  const corners = buildPart({ kind: "plate", size: [0.12, 0.12, 0.008], holes: "corners" }).primitives;
  const grid = buildPart({ kind: "plate", size: [0.16, 0.12, 0.006], holes: "grid", material: "acrylic" }).primitives;
  const slot = buildPart({ kind: "plate", size: [0.16, 0.12, 0.006], holes: "slot" }).primitives;
  for (const primitives of [none, corners, grid, slot]) {
    assert.equal(primitives.length, 1);
    assert.equal(primitives[0].shape, "extrudedPlate");
    assert.equal(primitives[0].params.plane, "xy");
    assert.ok((primitives[0].params.bevel ?? 0) > 0);
  }
  assert.equal(none[0].params.holes?.length ?? 0, 0);
  assert.equal(corners[0].params.holes?.length, 4);
  assert.ok((grid[0].params.holes?.length ?? 0) > 4, "grid plate has interior ring holes");
  assert.equal(grid[0].material, "acrylic");
  assert.equal(slot[0].params.holes?.length, 4);
  assert.equal(slot[0].params.slots?.length, 2);
});

test("disc builder makes toothed platters with bolt circles and center bores", () => {
  const plain = buildPart({ kind: "disc", radius: 0.04, holes: "none" }).primitives;
  const toothed = buildPart({ kind: "disc", radius: 0.05, teeth: true, holes: "boltCircle" }).primitives;
  const center = buildPart({ kind: "disc", radius: 0.02, holes: "center", material: "aluminum-dark" }).primitives;
  assertPrimitivesValid(plain, "disc-plain");
  assertPrimitivesValid(toothed, "disc-toothed");
  assertPrimitivesValid(center, "disc-center");
  assert.equal(plain.length, 1, "no holes style → single extrusion without bore");
  const body = toothed[0];
  assert.equal(body.shape, "extrudedPlate");
  assert.equal(body.material, "aluminum");
  assert.ok((body.params.outline?.length ?? 0) > 100, "toothed rim has many outline points");
  assert.ok((plain[0].params.outline?.length ?? 0) < (body.params.outline?.length ?? 0));
  assert.equal(body.params.holes?.length, 1, "center bore through-hole");
  const bolts = toothed.slice(1);
  assert.equal(bolts.length, 8, "8 bolts on the pitch circle");
  assert.ok(bolts.every((primitive) => primitive.material === "steel" && primitive.params.segments === 6));
  const boltPitch = Math.hypot(bolts[0].position![0], bolts[0].position![1]);
  assert.ok(Math.abs(boltPitch - 0.05 * 0.68) < 1e-9);
  assert.ok(center.some((primitive) => primitive.material === "aluminum-dark" && primitive.shape === "cylinder"));
  assert.ok(center.some((primitive) => primitive.shape === "cylinder" && primitive.params.segments === 16));
});

test("link builder makes a clevis arm: web with real cutouts, twin fork cheeks and a cross-bolt", () => {
  const link = buildPart({ kind: "link", length: 0.15, width: 0.036, material: "aluminum" }).primitives;
  const noHoles = buildPart({ kind: "link", length: 0.15, width: 0.036, lighteningHoles: false }).primitives;
  const short = buildPart({ kind: "link", length: 0.06, width: 0.03 }).primitives;
  assertPrimitivesValid(link, "clevis-link");
  assertPrimitivesValid(noHoles, "clevis-link-no-holes");
  assertPrimitivesValid(short, "short-link");

  const extruded = link.filter((primitive) => primitive.shape === "extrudedPlate");
  // web + two cheeks (+ none of the fork holes are extruded; they are holes in the cheek profiles)
  assert.ok(extruded.length >= 3, "web + two fork cheeks");
  const web = extruded[0];
  assert.equal(web.params.plane, "xz");
  assert.equal(web.params.thickness, 0.018, "default web thickness fits the fork gap");
  assert.ok((web.params.thickness ?? 0) <= FORK_GAP - 0.003);
  const webHoles = web.params.holes ?? [];
  assert.ok(webHoles.length >= 2, "web has real lightening through-holes");
  assert.ok(webHoles.every((hole) => hole.x === 0 && hole.r > 0 && hole.r < 0.036 / 2));
  const noHoleWeb = noHoles[0];
  assert.equal((noHoleWeb.params.holes ?? []).length, 0, "lighteningHoles:false removes web cutouts");

  const cheeks = extruded.filter((primitive) => primitive !== web);
  assert.equal(cheeks.length, 2, "twin fork cheeks");
  const cheekYs = cheeks.map((cheek) => cheek.position?.[1] ?? 0).sort((a, b) => a - b);
  assert.ok(Math.abs(cheekYs[0] + CHEEK_OFFSET) < 1e-9 && Math.abs(cheekYs[1] - CHEEK_OFFSET) < 1e-9);
  assert.ok(cheeks.every((cheek) => cheek.params.thickness === CHEEK_THICKNESS && cheek.params.plane === "xz"));
  for (const cheek of cheeks) {
    const cheekHoles = cheek.params.holes ?? [];
    assert.ok(cheekHoles.some((hole) => hole.x === 0 && hole.y === 0 && Math.abs(hole.r - 0.006) < 1e-9), "pivot hole at the joint");
  }
  // The fork is wider than the web so it visibly wraps the parent boss.
  const webOutline = web.params.outline ?? [];
  const maxWebX = Math.max(...webOutline.map(([x]) => Math.abs(x)));
  const cheekOutline = cheeks[0].params.outline ?? [];
  const maxCheekX = Math.max(...cheekOutline.map(([x]) => Math.abs(x)));
  assert.ok(maxCheekX > maxWebX, "fork cheeks wrap outside the web boss");
  // Cross-bolt hex heads sit just outside both cheek faces.
  const boltHeads = link.filter(
    (primitive) => primitive.shape === "cylinder" && primitive.params.segments === 6 && Math.abs(Math.abs(primitive.position?.[1] ?? 0) - (CHEEK_OUTER + 0.0008)) < 1e-9,
  );
  assert.equal(boltHeads.length, 2, "cross-bolt heads on both fork cheeks");
  // Short links still build valid geometry; medium links get at least one web cutout.
  assert.ok(short.length >= 3);
  const medium = buildPart({ kind: "link", length: 0.1, width: 0.032 }).primitives;
  assert.ok((medium[0].params.holes?.length ?? 0) >= 1, "medium link has a web cutout");
});

test("strut builder makes a vertical web with a rounded top boss and real holes", () => {
  const strut = buildPart({ kind: "strut", length: 0.07, width: 0.038, holes: true }).primitives;
  const solid = buildPart({ kind: "strut", length: 0.07, width: 0.038, holes: false, material: "aluminum-dark" }).primitives;
  assertPrimitivesValid(strut, "strut");
  assert.equal(strut.length, 1);
  assert.equal(strut[0].shape, "extrudedPlate");
  assert.equal(strut[0].params.plane, "xz");
  assert.equal(strut[0].material, "aluminum");
  assert.ok((strut[0].params.holes?.length ?? 0) >= 1);
  assert.equal((solid[0].params.holes ?? []).length, 0);
  assert.equal(solid[0].material, "aluminum-dark");
  const outline = strut[0].params.outline ?? [];
  const maxY = Math.max(...outline.map(([, y]) => y));
  assert.ok(Math.abs(maxY - (0.07 + 0.038 / 2)) < 1e-9, "rounded boss is centered on z=length (joint axis)");
  const minY = Math.min(...outline.map(([, y]) => y));
  assert.ok(Math.abs(minY) < 1e-9, "strut sits on the platter at z=0");
});

test("bracket builder makes cut-sheet U, L and pan-tilt yokes with real holes and bolts", () => {
  const l = buildPart({ kind: "bracket", style: "l", width: 0.06, height: 0.05, depth: 0.04, thickness: 0.003 }).primitives;
  const u = buildPart({ kind: "bracket", style: "u", width: 0.06, height: 0.05, depth: 0.04, thickness: 0.003 }).primitives;
  const panTilt = buildPart({ kind: "bracket", style: "pan-tilt", width: 0.068, height: 0.05, depth: 0.05, thickness: 0.004 }).primitives;
  assertPrimitivesValid(l, "l-bracket");
  assertPrimitivesValid(u, "u-bracket");
  assertPrimitivesValid(panTilt, "pan-tilt-bracket");

  const panEars = panTilt.filter((primitive) => primitive.shape === "extrudedPlate" && primitive.params.plane === "yz");
  assert.equal(panEars.length, 2, "pan-tilt has two fork ears");
  for (const ear of panEars) {
    assert.equal(ear.params.thickness, CHEEK_THICKNESS);
    assert.ok(Math.abs(Math.abs(ear.position?.[0] ?? 0) - CHEEK_OFFSET) < 1e-9, "ears straddle at ±CHEEK_OFFSET");
    assert.ok((ear.params.holes ?? []).some((hole) => hole.x === 0 && hole.r === 0.006), "tilt pivot hole");
  }
  assert.ok(panTilt.some((primitive) => primitive.shape === "extrudedPlate" && primitive.params.plane === "xy"), "base plate");
  const baseBolts = panTilt.filter((primitive) => primitive.shape === "cylinder" && primitive.params.segments === 6);
  assert.equal(baseBolts.length, 4, "four base mounting bolts");

  const uEars = u.filter((primitive) => primitive.shape === "extrudedPlate" && primitive.params.plane === "yz");
  assert.equal(uEars.length, 2);
  assert.ok(u.some((primitive) => primitive.shape === "cylinder" && primitive.params.segments === 6), "U ear axle bolts");
  const lWall = l.filter((primitive) => primitive.shape === "extrudedPlate" && primitive.params.plane === "xz");
  assert.equal(lWall.length, 1, "L bracket has one vertical wall");
  assert.equal(lWall[0].params.holes?.length, 3, "wall has through-holes");
});

test("gripper builder makes a wrist clevis, flange, body, pivoting jaws, linkage bars and rubber pads", () => {
  const gripper = buildPart({ kind: "gripper", fingerLength: 0.055, width: 0.066, opening: 0.028 }).primitives;
  assertPrimitivesValid(gripper, "gripper");
  // Fork cheeks (2) + neck (1) + flange (1) + body (1) + side plates (2) + jaws (2) + pedestal + 2 bars
  assert.ok(gripper.filter((primitive) => primitive.shape === "extrudedPlate").length >= 8);
  assert.equal(gripper.filter((primitive) => primitive.material === "rubber").length, 2, "two rubber grip pads");
  assert.ok(gripper.some((primitive) => primitive.material === "plastic-dark" && primitive.shape === "roundedBox"), "molded body");
  assert.ok(gripper.some((primitive) => primitive.shape === "extrudedPlate" && primitive.material === "aluminum"), "machined jaws/fork");
  const heelPads = gripper.filter((primitive) => primitive.material === "rubber");
  for (const pad of heelPads) {
    const [, y, z] = pad.position ?? [0, 0, 0];
    assert.ok(Math.abs(Math.abs(y) - (0.028 / 2 - 0.0009)) < 1e-9, "pads on the inner jaw faces, jaws open along Y");
    assert.ok(z > 0.06, "pads near the finger tips");
  }
  // Jaws separate along Y (the pitch axis) so they open horizontally in any arm pose.
  const jawPlates = gripper.filter(
    (primitive) => primitive.shape === "extrudedPlate" && primitive.params.plane === "yz" && primitive.material === "aluminum",
  );
  assert.equal(jawPlates.length, 2, "two jaw plates in the YZ plane");
  const jawYs = jawPlates.flatMap((jaw) => (jaw.params.outline ?? []).map(([u]) => u));
  assert.ok(Math.min(...jawYs) < -0.02 && Math.max(...jawYs) > 0.02, "jaw pair straddles the tool axis along Y");
  assert.ok(heelPads.length === 2 && heelPads[0].position![1] * heelPads[1].position![1] < 0, "pads on opposite jaws");
  // Fork cheeks match the link joiner geometry so the wrist joint module bolts line up.
  const forkCheeks = gripper.filter(
    (primitive) => primitive.shape === "extrudedPlate" && primitive.params.plane === "xz" && Math.abs(Math.abs(primitive.position?.[1] ?? 0) - CHEEK_OFFSET) < 1e-9 && primitive.params.thickness === CHEEK_THICKNESS,
  );
  assert.equal(forkCheeks.length, 2, "wrist clevis fork cheeks");
  // No electronics materials anywhere.
  assert.equal(gripper.some((primitive) => primitive.material === "pcb-green" || primitive.material === "servo-blue"), false);
});

test("legacy camera part renders as a neutral mechanical head plate (no lens/PCB/electronics)", () => {
  const camera = buildPart({ kind: "camera", boardWidth: 0.032, boardHeight: 0.03, lensRadius: 0.011 }).primitives;
  assertPrimitivesValid(camera, "legacy-camera-head");
  assert.equal(camera.length, 1);
  assert.equal(camera[0].shape, "extrudedPlate");
  assert.equal(camera[0].material, "aluminum");
  assert.equal(camera[0].params.holes?.length, 4, "four mounting holes");
  assert.equal(camera.some((primitive) => primitive.material === "pcb-green" || primitive.material === "lens-glass"), false);
});

test("screw and standoff builders: hex standoffs, round rubber feet", () => {
  const screw = buildPart({ kind: "screw", length: 0.01, radius: 0.002 }).primitives;
  assertPrimitivesValid(screw, "screw");
  assert.equal(screw.length, 2);
  assert.ok(screw.every((primitive) => primitive.material === "steel"));

  const brass = buildPart({ kind: "standoff", length: 0.012, radius: 0.0025 }).primitives;
  assertPrimitivesValid(brass, "standoff");
  assert.equal(brass[0].material, "brass");
  assert.equal(brass[0].params.segments, 6);
  assert.equal(brass[0].position?.[2], 0.006, "standoff grows upward from z=0");

  const foot = buildPart({ kind: "standoff", length: 0.004, radius: 0.009, material: "rubber" }).primitives;
  assertPrimitivesValid(foot, "rubber-foot");
  assert.equal(foot[0].material, "rubber");
  assert.ok((foot[0].params.segments ?? 0) >= 18, "rubber feet are round, not hex");
  // AI-generated parts may omit material; wide/short standoffs still read as rubber feet.
  const inferredFoot = buildPart({ kind: "standoff", length: 0.004, radius: 0.009 }).primitives;
  assert.equal(inferredFoot[0].material, "rubber");
  assert.ok((inferredFoot[0].params.segments ?? 0) >= 18);
  const inferredSpacer = buildPart({ kind: "standoff", length: 0.016, radius: 0.0045 }).primitives;
  assert.equal(inferredSpacer[0].material, "brass");
  assert.equal(inferredSpacer[0].params.segments, 6);
});

test("joint module constants and builders match the fork geometry (pitch clevis + yaw slewing ring)", () => {
  assert.ok(Math.abs(CHEEK_OFFSET - (FORK_GAP / 2 + CHEEK_THICKNESS / 2)) < 1e-12);
  assert.ok(Math.abs(CHEEK_OUTER - (CHEEK_OFFSET + CHEEK_THICKNESS / 2)) < 1e-12);
  assert.equal(JOINT_CAP_RADIUS, 0.0122);
  assert.ok(Math.abs(JOINT_CAP_OFFSET - (CHEEK_OUTER + 0.0013)) < 1e-12);

  const clevis = buildClevisJointModule();
  assertPrimitivesValid(clevis, "clevis-joint");
  const drum = clevis[0];
  assert.equal(drum.material, "aluminum-black");
  assert.ok(Math.abs((drum.params.radiusTop ?? 0) - JOINT_DRUM_RADIUS) < 1e-9);
  assert.ok((drum.params.height ?? 0) < FORK_GAP, "drum fits inside the fork gap");
  const caps = clevis.filter(
    (primitive) => primitive.shape === "cylinder" && primitive.material === "aluminum-dark" && Math.abs((primitive.params.radiusTop ?? 0) - JOINT_CAP_RADIUS) < 1e-9,
  );
  assert.equal(caps.length, 2, "bearing caps on both outer cheeks");
  const capZ = caps.map((cap) => Math.abs(cap.position?.[2] ?? 0));
  assert.ok(capZ.every((z) => Math.abs(z - JOINT_CAP_OFFSET) < 1e-9));
  // Caps start right at the cheek outer faces (no floating caps).
  const capHalf = (caps[0].params.height ?? 0) / 2;
  assert.ok(Math.abs(CHEEK_OUTER + 0.0001 - (JOINT_CAP_OFFSET - capHalf)) < 0.0002);
  const hexBolts = clevis.filter((primitive) => primitive.params.segments === 6);
  assert.ok(hexBolts.length >= 10, "central axle bolt + 4 cap bolts on each side");
  assert.ok(hexBolts.every((primitive) => primitive.material === "steel" && Math.abs(primitive.position?.[2] ?? 0) >= JOINT_CAP_OFFSET));

  const ring = buildSlewingRing(0.046);
  assertPrimitivesValid(ring, "slewing-ring");
  assert.equal(ring[0].material, "aluminum-black");
  assert.equal(ring[0].params.radiusTop, 0.046);
  assert.ok((ring[0].position?.[2] ?? 0) < 0, "slewing ring sits below the joint plane under the child platter");
  assert.ok(ring.some((primitive) => primitive.material === "steel"));
});

test("arm fixtures follow the mechanical joint chain (links end where child joints start)", () => {
  for (const fixture of [ARM_3DOF, ARM_4DOF_GRIPPER]) {
    const linkParts = new Map(fixture.links.map((link) => [link.id, link.parts ?? []]));
    const getLinkPart = (linkId: string, kind: string) => linkParts.get(linkId)?.find((part) => part.kind === kind);
    const upper = getLinkPart("upper_arm", "link") as { length: number } | undefined;
    const forearm = getLinkPart("forearm", "link") as { length: number } | undefined;
    assert.ok(upper && forearm);
    const elbow = fixture.joints.find((joint) => joint.id === "elbow")!;
    assert.equal(upper.length, elbow.origin[2], "upper arm link spans shoulder → elbow");
    const wrist = fixture.joints.find((joint) => joint.id === "wrist");
    if (wrist) assert.equal(forearm.length, wrist.origin[2], "forearm link spans elbow → wrist");
    else assert.ok(Math.abs(forearm.length - 0.115) < 1e-9);
    // Turret strut reaches the shoulder joint above the platter.
    const strut = getLinkPart("turret", "strut") as { length: number; origin?: [number, number, number] } | undefined;
    const platter = getLinkPart("turret", "disc") as { thickness?: number } | undefined;
    const shoulder = fixture.joints.find((joint) => joint.id === "shoulder")!;
    assert.ok(strut && platter);
    const platterTop = (platter.thickness ?? 0.006);
    assert.equal(strut.origin?.[2], platterTop);
    assert.ok(Math.abs(platterTop + strut.length - shoulder.origin[2]) < 1e-9, "strut top boss is the shoulder joint");
  }
  const wrist = ARM_4DOF_GRIPPER.joints.find((joint) => joint.id === "wrist")!;
  assert.equal(wrist.origin[2], 0.115);
});
