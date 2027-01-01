import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { compileRobotToMjcf } from "./compiler.ts";
import { ARM_3DOF, ARM_4DOF_GRIPPER, IMPORTED_MESH_BRACKET, PAN_TILT_2DOF, cloneRobotFixture } from "./fixtures.ts";
import { createRoboticsArmDemoProject } from "./demo-project.ts";
import { resolveRobotJointDrives } from "./bindings.ts";
import { MultiBoardSimulator } from "../simulator/multi-board.ts";
import { RobotPhysicsSession } from "./simulation.ts";
import { importUrdfZip, parseUrdfRobot, UrdfImportError } from "./urdf-import.ts";
import { exportRobotUrdfBundle, exportRobotUrdfZip, exportRos2Package, MATERIAL_RGBA, parseUrdfMetadataComment, ros2PackageName } from "./urdf.ts";
import { parseXml } from "./xml.ts";
import { readZip, writeZip } from "./zip.ts";

const mujoco = await loadMujoco();

test("MJCF compilation for export opens and steps in official MuJoCo", () => {
  for (const fixture of [PAN_TILT_2DOF, ARM_3DOF, ARM_4DOF_GRIPPER]) {
    const compiled = compileRobotToMjcf(fixture);
    assert.ok(compiled.xml.startsWith("<mujoco "));
    const model = mujoco.MjModel.from_xml_string(compiled.xml);
    const data = new mujoco.MjData(model);
    try {
      assert.equal(model.nbody, fixture.links.length + 1);
      mujoco.mj_resetDataKeyframe(model, data, 0);
      mujoco.mj_forward(model, data);
      for (let index = 0; index < 100; index += 1) mujoco.mj_step(model, data);
      assert.ok(Number.isFinite(data.qpos[0] ?? 0));
      assert.ok(Number.isFinite(data.time));
    } finally {
      data.delete();
      model.delete();
    }
  }
});

test("URDF bundle export contains valid XML, inertial data, materials, meshes, and metadata", async () => {
  const robot = cloneRobotFixture(ARM_3DOF);
  const bundle = exportRobotUrdfBundle(robot);
  assert.equal(bundle.urdfFileName, "robot_3_dof_robot_arm.urdf");
  const root = parseXml(bundle.urdf);
  assert.equal(root.name, "robot");
  assert.equal(root.attributes.name, bundle.slug);
  assert.equal(root.children.filter((child) => child.name === "link").length, robot.links.length);
  assert.equal(root.children.filter((child) => child.name === "joint").length, robot.joints.length);
  const metadata = parseUrdfMetadataComment(bundle.urdf);
  assert.equal(metadata?.name, robot.name);
  assert.equal(metadata?.actuators.waist?.componentId, "servo_waist");
  assert.equal(metadata?.homeDeg.elbow, 90);
  assert.match(bundle.urdf, /<mesh filename="meshes\/base_part0\.stl"\/>/);
  assert.match(bundle.urdf, /<cylinder radius="0\.038" length="0\.008"\/>/);
  assert.match(bundle.urdf, /<box size="0\.2 0\.16 0\.008"\/>/);
  assert.match(bundle.urdf, /<limit lower="-1\.57079632679\d*" upper="1\.57079632679\d*" effort="0\.18" velocity="8\.7266462599\d*"\/>/);
  assert.match(bundle.urdf, /<inertia ixx=/);
  assert.match(bundle.urdf, /<material name="aluminum">/);
  assert.ok(bundle.meshes.length === robot.links.reduce((sum, link) => sum + link.parts.length, 0));
  for (const mesh of bundle.meshes) {
    assert.equal(mesh.data[0], 0x43); // "C" header
    const triangles = new DataView(mesh.data.buffer, mesh.data.byteOffset, mesh.data.byteLength).getUint32(80, true);
    assert.ok(triangles >= 12);
    assert.equal(mesh.data.length, 84 + triangles * 50);
  }
  const zip = exportRobotUrdfZip(robot);
  assert.deepEqual(zip, exportRobotUrdfZip(cloneRobotFixture(ARM_3DOF)), "bundle ZIP is deterministic");
  const entries = await readZip(zip);
  assert.ok(entries.has(bundle.urdfFileName));
  for (const mesh of bundle.meshes) assert.ok(entries.has(mesh.path), mesh.path);
  assert.equal(entries.size, 1 + bundle.meshes.length);
});

test("ROS 2 package has valid manifest, CMake, URDF ros2_control, launch, RViz, meshes, and controller config", async () => {
  const robot = cloneRobotFixture(ARM_4DOF_GRIPPER);
  const ros = exportRos2Package(robot);
  const packageName = ros2PackageName(robot);
  assert.equal(ros.packageName, packageName);
  assert.match(packageName, /^[a-z][a-z0-9_]*_description$/);
  const zip = ros.zip;
  assert.deepEqual(zip, exportRos2Package(cloneRobotFixture(ARM_4DOF_GRIPPER)).zip, "ROS package ZIP is deterministic");
  const entries = await readZip(zip);
  assert.ok(entries.has(`${packageName}/package.xml`));
  assert.ok(entries.has(`${packageName}/CMakeLists.txt`));
  assert.ok(entries.has(`${packageName}/urdf/${ros.slug}.urdf`));
  assert.ok(entries.has(`${packageName}/config/ros2_controllers.yaml`));
  assert.ok(entries.has(`${packageName}/launch/display.launch.py`));
  assert.ok(entries.has(`${packageName}/rviz/view_robot.rviz`));
  assert.ok(entries.has(`${packageName}/meshes/base_part0.stl`));
  assert.ok(ros.meshCount >= robot.links.reduce((sum, link) => sum + link.parts.length, 0));

  const packageXml = new TextDecoder().decode(entries.get(`${packageName}/package.xml`));
  const packageRoot = parseXml(packageXml);
  assert.equal(packageRoot.name, "package");
  assert.equal(packageRoot.attributes.format, "3");
  assert.ok(packageRoot.children.some((child) => child.name === "name" && child.text === packageName));
  assert.ok(packageRoot.children.some((child) => child.name === "buildtool_depend" && child.text === "ament_cmake"));
  const cmake = new TextDecoder().decode(entries.get(`${packageName}/CMakeLists.txt`));
  assert.match(cmake, /find_package\(ament_cmake REQUIRED\)/);
  assert.match(cmake, /install\(\s*DIRECTORY config launch meshes rviz urdf/);
  assert.match(cmake, /ament_package\(\)/);

  const urdf = new TextDecoder().decode(entries.get(`${packageName}/urdf/${ros.slug}.urdf`));
  const urdfRoot = parseXml(urdf);
  const ros2Control = urdfRoot.children.find((child) => child.name === "ros2_control");
  assert.ok(ros2Control, "URDF includes ros2_control");
  assert.match(urdf, new RegExp(`package://${packageName}/meshes/base_part0\\.stl`));
  const controlledJoints = ros2Control.children.filter((child) => child.name === "joint").map((child) => child.attributes.name);
  assert.deepEqual(controlledJoints, robot.joints.map((joint) => joint.id));
  const controllerYaml = new TextDecoder().decode(entries.get(`${packageName}/config/ros2_controllers.yaml`));
  assert.match(controllerYaml, /joint_state_broadcaster:/);
  assert.match(controllerYaml, /joint_trajectory_controller:/);
  assert.match(controllerYaml, new RegExp(`joints: \\[${robot.joints.map((joint) => `"${joint.id}"`).join(", ")}\\]`));
  const launch = new TextDecoder().decode(entries.get(`${packageName}/launch/display.launch.py`));
  assert.match(launch, /generate_launch_description/);
  assert.match(launch, /robot_state_publisher/);
  assert.match(launch, /rviz2/);
  const rviz = new TextDecoder().decode(entries.get(`${packageName}/rviz/view_robot.rviz`));
  assert.match(rviz, /rviz_default_plugins\/RobotModel/);
  assert.match(rviz, /Fixed Frame: world/);
  assert.ok(MATERIAL_RGBA.aluminum.length === 4);
});

test("URDF package round-trips through import, validates, compiles, binds, and simulates", async () => {
  const original = cloneRobotFixture(ARM_3DOF);
  const ros = exportRos2Package(original);
  const imported = await importUrdfZip(ros.zip);
  assert.equal(imported.source.linkCount, 4);
  assert.equal(imported.source.jointCount, 3);
  assert.equal(imported.robot.name, original.name);
  assert.equal(imported.robot.links.length, 4);
  assert.equal(imported.robot.joints.length, 3);
  assert.equal(imported.robot.links[0]!.parts.length, original.links[0]!.parts.length);
  assert.ok(imported.robot.links.every((link) => link.massKg !== undefined && link.inertiaDiagonalKgM2 !== undefined));
  const elbow = imported.robot.joints.find((joint) => joint.id === "elbow") as Extract<(typeof imported.robot.joints)[number], { type: "revolute" }>;
  assert.ok(Math.abs(elbow.limits.minDeg - (-10)) < 1e-9);
  assert.ok(Math.abs(elbow.limits.maxDeg - 140) < 1e-9);
  assert.equal(elbow.homeDeg, 90);
  assert.equal(elbow.damping, 0.02);
  assert.equal(elbow.actuator?.componentId, "servo_elbow");
  assert.equal(elbow.actuator?.servoModel, "mg996r");
  const compiled = compileRobotToMjcf(imported.robot);
  assert.ok(compiled.metadata.totalMassKg > 0);
  assert.equal(compiled.metadata.bodies.length, 4);

  // Bindings still resolve against the demo project and the imported robot steps under load.
  const demoProject = createRoboticsArmDemoProject();
  const simulator = new MultiBoardSimulator(demoProject.code);
  simulator.attachProject(demoProject);
  simulator.run();
  simulator.advance(0);
  simulator.advance(120);
  const bindings = resolveRobotJointDrives(imported.robot, demoProject, simulator.getSnapshot());
  assert.equal(bindings.activeCount, 3);
  const session = new RobotPhysicsSession(mujoco, imported.robot, { drives: bindings.drives });
  try {
    for (let index = 0; index < 400; index += 1) session.step();
    const snapshot = session.getSnapshot();
    assert.equal(snapshot.contacts, 0);
    for (const joint of Object.values(snapshot.joints)) {
      assert.ok(Number.isFinite(joint.angleDeg));
      assert.ok(joint.enabled);
    }
  } finally {
    session.dispose();
  }
  assert.equal(imported.warnings.some((warning) => /off-diagonal inertia/.test(warning)), false);
});

test("standalone URDF bundle import also works and external primitive URDF auto-grounds", async () => {
  const bundle = exportRobotUrdfBundle(cloneRobotFixture(PAN_TILT_2DOF));
  const imported = await importUrdfZip(bundle.zip);
  assert.equal(imported.robot.joints.length, 2);
  assert.equal(imported.robot.name, PAN_TILT_2DOF.name);

  const externalUrdf = `<?xml version="1.0"?>
<robot name="External Bot">
  <link name="Base-Link">
    <visual>
      <geometry><box size="0.2 0.2 0.05"/></geometry>
      <material name="blue"><color rgba="0.2 0.4 0.8 1"/></material>
    </visual>
    <collision>
      <origin xyz="0 0 0.05"/>
      <geometry><box size="0.2 0.2 0.05"/></geometry>
    </collision>
  </link>
  <link name="Arm-Link">
    <inertial>
      <origin xyz="0 0 0.1"/>
      <mass value="0.2"/>
      <inertia ixx="0.001" ixy="0" ixz="0" iyy="0.001" iyz="0" izz="0.0002"/>
    </inertial>
    <visual>
      <geometry><cylinder radius="0.02" length="0.2"/></geometry>
    </visual>
    <collision>
      <origin xyz="0 0 0.1"/>
      <geometry><cylinder radius="0.02" length="0.2"/></geometry>
    </collision>
  </link>
  <joint name="Shoulder-Joint" type="revolute">
    <parent link="Base-Link"/>
    <child link="Arm-Link"/>
    <origin xyz="0 0 0.3" rpy="0 0 0"/>
    <axis xyz="0 1 0"/>
    <limit lower="-1.0" upper="1.0" effort="1.0" velocity="1.0"/>
    <dynamics damping="0.04" friction="0.01"/>
  </joint>
</robot>`;
  const zip = writeZip([{ path: "external/external.urdf", data: externalUrdf }]);
  const parsed = await importUrdfZip(zip);
  assert.equal(parsed.robot.name, "External Bot");
  assert.equal(parsed.robot.links.length, 2);
  assert.equal(parsed.robot.joints.length, 1);
  const joint = parsed.robot.joints[0] as Extract<(typeof parsed.robot.joints)[number], { type: "revolute" }>;
  assert.equal(joint.homeDeg, 0);
  assert.equal(joint.actuator, undefined);
  assert.equal(joint.damping, 0.04);
  assert.equal(joint.frictionLoss, 0.01);
  assert.ok(parsed.robot.links.every((link) => link.id === link.id.toLowerCase() && /^[a-z][a-z0-9_]*$/.test(link.id)));
  const root = parsed.robot.links.find((link) => link.id === joint.parentLinkId)!;
  const rootBoundsMinZ = Math.min(...root.parts.map((part) => (part.origin?.[2] ?? 0) - (part.kind === "plate" ? part.size[2] / 2 : part.kind === "disc" ? (part.thickness ?? 0) / 2 : 0)));
  assert.ok(Math.abs(rootBoundsMinZ) < 1e-6, "root was grounded");
  assert.ok(parsed.warnings.some((warning) => /Rebased imported robot/.test(warning)));
  // Passive imported joint compiles and steps in MuJoCo.
  const compiled = compileRobotToMjcf(parsed.robot);
  const model = mujoco.MjModel.from_xml_string(compiled.xml);
  const data = new mujoco.MjData(model);
  try {
    mujoco.mj_resetDataKeyframe(model, data, 0);
    mujoco.mj_forward(model, data);
    for (let index = 0; index < 100; index += 1) mujoco.mj_step(model, data);
    assert.ok(Number.isFinite(data.qpos[0] ?? 0));
  } finally {
    data.delete();
    model.delete();
  }
});

test("URDF and ROS export/import round-trips mesh parts and includes mesh assets", async () => {
  const original = cloneRobotFixture(IMPORTED_MESH_BRACKET);
  const originalPart = original.links[0]!.parts[0]!;
  assert.equal(originalPart.kind, "mesh");
  const originalAsset = original.meshAssets![originalPart.kind === "mesh" ? originalPart.assetId : ""]!;
  for (const zip of [exportRobotUrdfZip(original), exportRos2Package(original).zip]) {
    const imported = await importUrdfZip(zip);
    assert.equal(imported.robot.links.length, 1);
    const part = imported.robot.links[0]!.parts[0]!;
    assert.equal(part.kind, "mesh");
    const importedAsset = imported.robot.meshAssets?.[part.kind === "mesh" ? part.assetId : ""];
    assert.equal(importedAsset?.format, "stl");
    assert.equal(importedAsset?.triangleCount, originalAsset.triangleCount);
    const compiled = compileRobotToMjcf(imported.robot);
    const model = mujoco.MjModel.from_xml_string(compiled.xml);
    const data = new mujoco.MjData(model);
    try {
      mujoco.mj_resetDataKeyframe(model, data, 0);
      mujoco.mj_forward(model, data);
      for (let index = 0; index < 100; index += 1) mujoco.mj_step(model, data);
      assert.ok(Number.isFinite(data.qpos[0] ?? 0));
    } finally {
      data.delete();
      model.delete();
    }
  }

  // External URDF with only visual mesh + archive mesh imports as a mesh part.
  const external = `<?xml version="1.0"?><robot name="Mesh Bot"><link name="base"><visual><geometry><mesh filename="meshes/bracket.stl"/></geometry></visual></link></robot>`;
  const meshBytes = new Uint8Array(84 + 50);
  const meshView = new DataView(meshBytes.buffer);
  meshBytes.set(new TextEncoder().encode("solid visual"), 0);
  meshView.setUint32(80, 1, true);
  // One triangle in binary STL layout.
  const values = [0, 0, 1, 0, 0, 0, 0.05, 0, 0, 0, 0.05, 0.05];
  values.forEach((value, index) => meshView.setFloat32(84 + index * 4, value, true));
  const parsed = await importUrdfZip(writeZip([
    { path: "robot.urdf", data: external },
    { path: "meshes/bracket.stl", data: meshBytes },
  ]));
  assert.equal(parsed.robot.links[0]!.parts[0]!.kind, "mesh");
});

test("URDF import reports clear errors for unsafe or unsupported constructs", async () => {
  const base = (body: string) => `<?xml version="1.0"?><robot name="Bad">${body}</robot>`;
  const link = `<link name="base"><collision><geometry><box size="0.1 0.1 0.1"/></geometry></collision></link>`;
  const second = `<link name="arm"><collision><geometry><box size="0.05 0.05 0.2"/></geometry></collision></link>`;
  assert.throws(() => parseUrdfRobot(base(`<link name="base"><collision><geometry><sphere radius="0.05"/></geometry></collision></link>`)), /Unsupported geometry <sphere>/);
  assert.throws(() => parseUrdfRobot(base(`<link name="base"><visual><geometry><mesh filename="x.stl"/></geometry></visual></link>`)), /mesh-only geometry/);
  assert.throws(() => parseUrdfRobot(base(`${link}${second}<joint name="j" type="fixed"><parent link="base"/><child link="arm"/><limit lower="0" upper="1"/></joint>`)), /Unsupported URDF joint type "fixed"/);
  assert.throws(() => parseUrdfRobot(base(`${link}${second}<joint name="j" type="continuous"><parent link="base"/><child link="arm"/></joint>`)), /Unsupported URDF joint type "continuous"/);
  assert.throws(() => parseUrdfRobot(base(`${link}${second}<joint name="j" type="revolute"><parent link="base"/><child link="arm"/><axis xyz="1 0 0"/><limit lower="0" upper="1"/><mimic joint="other"/></joint>`)), /Mimic joints are not supported/);
  assert.throws(() => parseUrdfRobot(base(`${link}${second}<joint name="j" type="revolute"><parent link="base"/><child link="arm"/><origin xyz="0 0 0.2" rpy="0 0.2 0"/><axis xyz="0 1 0"/><limit lower="-1" upper="1"/></joint>`)), /Rotated joint origins are not supported/);
  assert.throws(() => parseUrdfRobot(base(`<link name="base"><inertial><origin xyz="0 0 0" rpy="0.1 0 0"/><mass value="1"/><inertia ixx="0.1" ixy="0" ixz="0" iyy="0.1" iyz="0" izz="0.1"/></inertial><collision><geometry><box size="0.1 0.1 0.1"/></geometry></collision></link>`)), /Rotated inertial frames are not supported/);
  assert.throws(() => parseUrdfRobot("not xml"), /Invalid URDF XML/);
  assert.throws(() => parseUrdfRobot("<!DOCTYPE robot><robot/>"), /Invalid URDF XML: XML documents with DOCTYPE/);
  assert.throws(() => parseUrdfRobot("<notrobot/>"), /root element must be <robot>/);
  assert.throws(() => parseUrdfRobot(base(`${link}${second}<joint name="j" type="revolute"><parent link="base"/><child link="arm"/><axis xyz="0 1 0"/></joint>`)), /must define a <limit/);
  assert.throws(() => parseUrdfRobot(base(`${link}${second}<joint name="j" type="revolute"><parent link="base"/><child link="missing"/><axis xyz="0 1 0"/><limit lower="-1" upper="1"/></joint>`)), /unknown child link/);
  assert.throws(() => parseUrdfRobot(base(`${link}${second}<joint name="j" type="revolute"><parent link="base"/><child link="arm"/><axis xyz="0 0 0"/><limit lower="-1" upper="1"/></joint>`)), /axis must be non-zero/);

  const meshUrdf = base(`<link name="base"><visual><geometry><mesh filename="meshes/missing.stl"/></geometry></visual><collision><geometry><box size="0.1 0.1 0.1"/></geometry></collision></link>`);
  await assert.rejects(() => importUrdfZip(writeZip([{ path: "robot.urdf", data: meshUrdf }])), /not present in the archive/);
  await assert.rejects(() => importUrdfZip(writeZip([{ path: "readme.txt", data: "hi" }])), /does not contain a \.urdf/);
  await assert.rejects(() => importUrdfZip(writeZip([{ path: "a.urdf", data: meshUrdf.replace("missing.stl", "a.stl") }, { path: "b.urdf", data: link }])), /exactly one \.urdf/);
  await assert.rejects(() => importUrdfZip(new Uint8Array(9 * 1024 * 1024)), /limit is 8 MiB/);
  await assert.rejects(() => importUrdfZip(new Uint8Array(10)), /Invalid URDF archive/);
  assert.ok(UrdfImportError);
});
