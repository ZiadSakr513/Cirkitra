import { compileRobotToMjcf } from "./compiler.ts";
import { degreesToRadians, rpyRadFromQuat } from "./math.ts";
import { MATERIAL_IDS, isMaterialId, type MaterialId } from "./materials.ts";
import { buildMeshAssetStl, buildPartStl } from "./mesh.ts";
import { defaultPartMaterial, partCollisionShapes } from "./parts.ts";
import { jointHomeValue, type RoboticsProject, type RobotJointActuator } from "./schema.ts";
import { resolveServoSpec } from "./servos.ts";
import { writeZip, type ZipInputEntry } from "./zip.ts";

export const URDF_METADATA_PREFIX = "cirkitra-robot-metadata:";
export const URDF_METADATA_VERSION = 1;
export const URDF_MAX_MESH_PARTS = 80;

export const MATERIAL_RGBA: Readonly<Record<MaterialId, readonly [number, number, number, number]>> = Object.freeze({
  aluminum: [0xa9 / 255, 0xb4 / 255, 0xc0 / 255, 1],
  plastic: [0x2c / 255, 0x37 / 255, 0x42 / 255, 1],
  acrylic: [0x56 / 255, 0x75 / 255, 0x8c / 255, 1],
  brass: [0xc7 / 255, 0xa3 / 255, 0x4a / 255, 1],
  steel: [0xcb / 255, 0xd4 / 255, 0xde / 255, 1],
  rubber: [0x18 / 255, 0x1d / 255, 0x23 / 255, 1],
});

export interface UrdfExportMetadata {
  version: number;
  name: string;
  homeDeg: Record<string, number>;
  actuators: Record<string, RobotJointActuator>;
  /** Closed-loop / gear constraints that URDF cannot represent (kept in metadata only). */
  omittedConstraints?: string[];
}

export interface UrdfBundleExport {
  slug: string;
  urdfFileName: string;
  urdf: string;
  meshes: Array<{ fileName: string; path: string; data: Uint8Array }>;
  files: ZipInputEntry[];
  zip: Uint8Array;
}

export interface Ros2PackageExport {
  packageName: string;
  slug: string;
  files: ZipInputEntry[];
  zip: Uint8Array;
  urdf: string;
  meshCount: number;
}

export function robotSlug(name: string): string {
  let slug = name.toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40)
    .replace(/_+$/g, "");
  if (!slug) slug = "robot";
  if (!/^[a-z]/.test(slug)) slug = `robot_${slug}`.slice(0, 40);
  return slug;
}

export function ros2PackageName(robot: Pick<RoboticsProject, "name">): string {
  return `${robotSlug(robot.name)}_description`;
}

function formatNumber(value: number, precision = 15): string {
  if (!Number.isFinite(value)) throw new Error("Cannot write a non-finite number to URDF.");
  const rounded = Number(value.toFixed(precision));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function vecText(value: readonly number[], precision = 15): string {
  return value.map((component) => formatNumber(component, precision)).join(" ");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&apos;");
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function encodeBase64(bytes: Uint8Array): string {
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = bytes[index + 1] ?? 0;
    const c = bytes[index + 2] ?? 0;
    const triplet = (a << 16) | (b << 8) | c;
    output += BASE64_ALPHABET[(triplet >> 18) & 63];
    output += BASE64_ALPHABET[(triplet >> 12) & 63];
    output += index + 1 < bytes.length ? BASE64_ALPHABET[(triplet >> 6) & 63] : "=";
    output += index + 2 < bytes.length ? BASE64_ALPHABET[triplet & 63] : "=";
  }
  return output;
}

export function decodeBase64(text: string): Uint8Array {
  const cleaned = text.replace(/\s+/g, "");
  if (cleaned.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(cleaned)) throw new Error("Invalid base64 metadata.");
  const bytes: number[] = [];
  for (let index = 0; index < cleaned.length; index += 4) {
    const chunk = cleaned.slice(index, index + 4);
    const values = [...chunk].map((char) => char === "=" ? 0 : BASE64_ALPHABET.indexOf(char));
    if (values.some((value) => value < 0)) throw new Error("Invalid base64 metadata.");
    bytes.push((values[0]! << 2) | (values[1]! >> 4));
    if (chunk[2] !== "=") bytes.push(((values[1]! & 15) << 4) | (values[2]! >> 2));
    if (chunk[3] !== "=") bytes.push(((values[2]! & 3) << 6) | values[3]!);
  }
  return new Uint8Array(bytes);
}

function meshFileName(linkId: string, partIndex: number): string {
  return `${linkId}_part${partIndex}.stl`;
}

function jointLimitEffortVelocity(actuator: RobotJointActuator | null): { effort: number; velocity: number } {
  if (!actuator) return { effort: 0, velocity: 0 };
  const servo = resolveServoSpec(actuator.servoModel ?? "generic", {
    maxTorqueNm: actuator.maxTorqueNm,
    maxSpeedDegPerSec: actuator.maxSpeedDegPerSec,
  });
  return { effort: servo.maxTorqueNm, velocity: degreesToRadians(servo.noLoadSpeedDegPerSec) };
}

function renderRos2Control(robot: RoboticsProject): string[] {
  if (robot.joints.length === 0) return [];
  const lines = [
    `  <ros2_control name="${escapeXml(robotSlug(robot.name))}_system" type="system">`,
    `    <hardware>`,
    `      <plugin>mock_components/GenericSystem</plugin>`,
    `      <param name="calculate_dynamics">true</param>`,
    `    </hardware>`,
  ];
  for (const joint of robot.joints) {
    lines.push(
      `    <joint name="${escapeXml(joint.id)}">`,
      `      <command_interface name="position"/>`,
      `      <state_interface name="position"/>`,
      `      <state_interface name="velocity"/>`,
      `    </joint>`,
    );
  }
  lines.push("  </ros2_control>");
  return lines;
}

function buildUrdf(
  robot: RoboticsProject,
  options: { slug: string; meshUriPrefix: string; includeRos2Control: boolean },
): { urdf: string; meshes: Array<{ fileName: string; data: Uint8Array }> } {
  const compiled = compileRobotToMjcf(robot);
  const metadata = compiled.metadata;
  const bodyByLink = new Map(metadata.bodies.map((body) => [body.linkId, body]));
  const jointById = new Map(metadata.joints.map((joint) => [joint.jointId, joint]));
  const linkById = new Map(robot.links.map((link) => [link.id, link]));
  const meshes: Array<{ fileName: string; data: Uint8Array }> = [];
  const usedMaterials = new Set<MaterialId>();

  for (const link of robot.links) {
    link.parts.forEach((part, partIndex) => {
      usedMaterials.add(defaultPartMaterial(part));
      const meshAsset = part.kind === "mesh" ? robot.meshAssets?.[part.assetId] : undefined;
      meshes.push({
        fileName: meshFileName(link.id, partIndex),
        data: meshAsset && part.kind === "mesh"
          ? buildMeshAssetStl(meshAsset, part.scale ?? 1, { origin: part.origin ?? [0, 0, 0], rotationDeg: part.rotationDeg ?? [0, 0, 0] })
          : buildPartStl(part),
      });
    });
  }
  if (meshes.length > URDF_MAX_MESH_PARTS) throw new Error("Robot has too many parts for mesh export.");
  const usedMaterialList = MATERIAL_IDS.filter((id) => usedMaterials.has(id));

  const omittedConstraints = (robot.constraints ?? []).map((constraint) => `${constraint.type}:${constraint.id}`);
  const exportMetadata: UrdfExportMetadata = {
    version: URDF_METADATA_VERSION,
    name: robot.name,
    homeDeg: Object.fromEntries(robot.joints.map((joint) => [joint.id, jointHomeValue(joint)])),
    actuators: Object.fromEntries(
      robot.joints
        .filter((joint): joint is typeof joint & { actuator: RobotJointActuator } => Boolean(joint.actuator))
        .map((joint) => [joint.id, joint.actuator]),
    ),
    ...(omittedConstraints.length > 0 ? { omittedConstraints } : {}),
  };
  const metadataComment = `${URDF_METADATA_PREFIX}${encodeBase64(new TextEncoder().encode(JSON.stringify(exportMetadata)))}`;

  const lines: string[] = [
    `<?xml version="1.0" encoding="utf-8"?>`,
    `<robot name="${escapeXml(options.slug)}">`,
    `  <!-- ${metadataComment} -->`,
  ];
  if (omittedConstraints.length > 0) {
    lines.push(
      `  <!-- URDF cannot represent closed loops; exported as the open tree with passive joints. Omitted constraints: ${escapeXml(omittedConstraints.join(", "))} -->`,
    );
  }
  for (const materialId of usedMaterialList) {
    const rgba = MATERIAL_RGBA[materialId];
    lines.push(`  <material name="${materialId}">`, `    <color rgba="${vecText(rgba, 6)}"/>`, `  </material>`);
  }

  for (const body of metadata.bodies) {
    const link = linkById.get(body.linkId);
    if (!link) continue;
    lines.push(`  <link name="${escapeXml(link.id)}">`);
    lines.push(
      `    <inertial>`,
      `      <origin xyz="${vecText(body.centerOfMass)}" rpy="0 0 0"/>`,
      `      <mass value="${formatNumber(body.massKg)}"/>`,
      `      <inertia ixx="${formatNumber(body.inertiaKgM2.ixx)}" ixy="${formatNumber(body.inertiaKgM2.ixy)}" ixz="${formatNumber(body.inertiaKgM2.ixz)}" iyy="${formatNumber(body.inertiaKgM2.iyy)}" iyz="${formatNumber(body.inertiaKgM2.iyz)}" izz="${formatNumber(body.inertiaKgM2.izz)}"/>`,
      `    </inertial>`,
    );
    link.parts.forEach((part, partIndex) => {
      const materialId = defaultPartMaterial(part);
      const fileName = meshFileName(link.id, partIndex);
      const meshAsset = part.kind === "mesh" ? robot.meshAssets?.[part.assetId] : undefined;
      lines.push(
        `    <visual name="part_${partIndex}">`,
        `      <origin xyz="0 0 0" rpy="0 0 0"/>`,
        `      <geometry>`,
        `        <mesh filename="${escapeXml(`${options.meshUriPrefix}/${fileName}`)}"/>`,
        `      </geometry>`,
        `      <material name="${materialId}"/>`,
        `    </visual>`,
      );
      if (part.kind === "mesh" && meshAsset) {
        lines.push(
          `    <collision name="part_${partIndex}_c0">`,
          `      <origin xyz="0 0 0" rpy="0 0 0"/>`,
          `      <geometry><mesh filename="${escapeXml(`${options.meshUriPrefix}/${fileName}`)}"/></geometry>`,
          `    </collision>`,
        );
      } else {
        partCollisionShapes(part).forEach((shape, shapeIndex) => {
          if (shape.type === "convex") return;
          const rpy = rpyRadFromQuat(shape.quaternion);
          const geometry = shape.type === "box"
            ? `<box size="${vecText(shape.size)}"/>`
            : `<cylinder radius="${formatNumber(shape.radius)}" length="${formatNumber(shape.height)}"/>`;
          lines.push(
            `    <collision name="part_${partIndex}_c${shapeIndex}">`,
            `      <origin xyz="${vecText(shape.origin)}" rpy="${vecText(rpy)}"/>`,
            `      <geometry>${geometry}</geometry>`,
            `    </collision>`,
          );
        });
      }
    });
    lines.push(`  </link>`);
  }

  for (const joint of robot.joints) {
    const compiledJoint = jointById.get(joint.id);
    const body = bodyByLink.get(joint.childLinkId);
    if (!compiledJoint || !body) continue;
    const { effort, velocity } = jointLimitEffortVelocity(joint.actuator ?? null);
    const damping = compiledJoint.damping;
    const friction = compiledJoint.frictionLoss;
    const urdfType = joint.type === "prismatic" ? "prismatic" : joint.type === "continuous" ? "continuous" : "revolute";
    const limitLine = joint.type === "prismatic"
      ? `    <limit lower="${formatNumber(joint.limits.minMeters)}" upper="${formatNumber(joint.limits.maxMeters)}" effort="${formatNumber(effort)}" velocity="${formatNumber(velocity)}"/>`
      : joint.type === "continuous"
        ? `    <limit effort="${formatNumber(effort)}" velocity="${formatNumber(velocity)}"/>`
        : `    <limit lower="${formatNumber(degreesToRadians(joint.limits.minDeg))}" upper="${formatNumber(degreesToRadians(joint.limits.maxDeg))}" effort="${formatNumber(effort)}" velocity="${formatNumber(velocity)}"/>`;
    lines.push(
      `  <joint name="${escapeXml(joint.id)}" type="${urdfType}">`,
      `    <parent link="${escapeXml(joint.parentLinkId)}"/>`,
      `    <child link="${escapeXml(joint.childLinkId)}"/>`,
      `    <origin xyz="${vecText(joint.origin)}" rpy="0 0 0"/>`,
      `    <axis xyz="${vecText(compiledJoint.normalizedAxis)}"/>`,
      limitLine,
      `    <dynamics damping="${formatNumber(damping)}" friction="${formatNumber(friction)}"/>`,
      `  </joint>`,
    );
  }

  if (options.includeRos2Control) lines.push(...renderRos2Control(robot));
  lines.push(`</robot>`, "");
  return { urdf: lines.join("\n"), meshes };
}

/** Build a standalone URDF file plus generated meshes (relative meshes/ paths). */
export function exportRobotUrdfBundle(robot: RoboticsProject): UrdfBundleExport {
  const slug = robotSlug(robot.name);
  const { urdf, meshes } = buildUrdf(robot, { slug, meshUriPrefix: "meshes", includeRos2Control: false });
  const files: ZipInputEntry[] = [
    { path: `${slug}.urdf`, data: urdf },
    ...meshes.map((mesh) => ({ path: `meshes/${mesh.fileName}`, data: mesh.data })),
  ];
  return {
    slug,
    urdfFileName: `${slug}.urdf`,
    urdf,
    meshes: meshes.map((mesh) => ({ fileName: mesh.fileName, path: `meshes/${mesh.fileName}`, data: mesh.data })),
    files,
    zip: writeZip(files),
  };
}

export function exportRobotUrdfZip(robot: RoboticsProject): Uint8Array {
  return exportRobotUrdfBundle(robot).zip;
}

function yamlList(values: readonly string[]): string {
  return `[${values.map((value) => JSON.stringify(value)).join(", ")}]`;
}

function controllerConfig(robot: RoboticsProject): string {
  const joints = robot.joints.map((joint) => joint.id);
  const lines = [
    "controller_manager:",
    "  ros__parameters:",
    "    update_rate: 100",
    "    use_sim_time: false",
    "    joint_state_broadcaster:",
    "      type: joint_state_broadcaster/JointStateBroadcaster",
  ];
  if (joints.length > 0) {
    lines.push(
      "    joint_trajectory_controller:",
      "      type: joint_trajectory_controller/JointTrajectoryController",
    );
  }
  lines.push("", "joint_state_broadcaster:", "  ros__parameters:", "    use_sim_time: false");
  if (joints.length > 0) {
    lines.push(
      "",
      "joint_trajectory_controller:",
      "  ros__parameters:",
      `    joints: ${yamlList(joints)}`,
      "    command_interfaces:",
      "      - position",
      "    state_interfaces:",
      "      - position",
      "      - velocity",
    );
  }
  return `${lines.join("\n")}\n`;
}

function packageXml(packageName: string, robotName: string): string {
  return `<?xml version="1.0"?>
<?xml-model href="http://download.ros.org/schema/package_format3.xsd" schematypens="http://www.w3.org/2001/XMLSchema"?>
<package format="3">
  <name>${escapeXml(packageName)}</name>
  <version>0.1.0</version>
  <description>Cirkitra robot description package for ${escapeXml(robotName)}</description>
  <maintainer email="support@cirkitra.local">Cirkitra</maintainer>
  <license>Apache-2.0</license>
  <buildtool_depend>ament_cmake</buildtool_depend>
  <exec_depend>robot_state_publisher</exec_depend>
  <exec_depend>joint_state_publisher_gui</exec_depend>
  <exec_depend>rviz2</exec_depend>
  <exec_depend>controller_manager</exec_depend>
  <exec_depend>joint_state_broadcaster</exec_depend>
  <exec_depend>joint_trajectory_controller</exec_depend>
  <export>
    <build_type>ament_cmake</build_type>
  </export>
</package>
`;
}

function cmakeLists(packageName: string): string {
  return `cmake_minimum_required(VERSION 3.16)
project(${packageName})

find_package(ament_cmake REQUIRED)

install(
  DIRECTORY config launch meshes rviz urdf
  DESTINATION share/\${PROJECT_NAME}
)

ament_package()
`;
}

function displayLaunch(packageName: string, urdfRelativePath: string): string {
  return `import os

from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def generate_launch_description():
    package_share = get_package_share_directory(${JSON.stringify(packageName)})
    urdf_path = os.path.join(package_share, ${JSON.stringify(urdfRelativePath)})
    rviz_path = os.path.join(package_share, "rviz", "view_robot.rviz")
    with open(urdf_path, "r", encoding="utf-8") as urdf_file:
        robot_description = urdf_file.read()

    return LaunchDescription([
        DeclareLaunchArgument("use_sim_time", default_value="false"),
        Node(
            package="robot_state_publisher",
            executable="robot_state_publisher",
            parameters=[{
                "robot_description": robot_description,
                "use_sim_time": LaunchConfiguration("use_sim_time"),
            }],
        ),
        Node(
            package="joint_state_publisher_gui",
            executable="joint_state_publisher_gui",
        ),
        Node(
            package="rviz2",
            executable="rviz2",
            arguments=["-d", rviz_path],
        ),
    ])
`;
}

function rvizConfig(robotName: string): string {
  return `Panels:
  - Class: rviz_common/Displays
    Name: Displays
Visualization Manager:
  Class: ""
  Displays:
    - Class: rviz_default_plugins/Grid
      Name: Grid
      Enabled: true
    - Class: rviz_default_plugins/RobotModel
      Name: RobotModel
      Enabled: true
      Description Source: Topic
      Description Topic:
        Value: /robot_description
    - Class: rviz_default_plugins/TF
      Name: TF
      Enabled: true
  Global Options:
    Fixed Frame: world
    Background Color: 48; 48; 48
  Name: ${JSON.stringify(robotName)}
  Tools: []
  Views:
    Current:
      Class: rviz_default_plugins/Orbit
      Distance: 1.2
      Name: Current View
      Pitch: 0.45
      Yaw: 0.75
      Focal Point:
        X: 0
        Y: 0
        Z: 0.15
    Saved: ~
`;
}

/** Build the ROS 2 package files without zipping (for combined scene bundles). */
export function exportRos2PackageFiles(robot: RoboticsProject): Omit<Ros2PackageExport, "zip"> {
  const slug = robotSlug(robot.name);
  const packageName = ros2PackageName(robot);
  const { urdf, meshes } = buildUrdf(robot, {
    slug,
    meshUriPrefix: `package://${packageName}/meshes`,
    includeRos2Control: true,
  });
  const prefix = `${packageName}/`;
  const urdfRelative = `urdf/${slug}.urdf`;
  const files: ZipInputEntry[] = [
    { path: `${prefix}package.xml`, data: packageXml(packageName, robot.name) },
    { path: `${prefix}CMakeLists.txt`, data: cmakeLists(packageName) },
    { path: `${prefix}README.md`, data: `# ${robot.name}\n\nGenerated by Cirkitra (ROS 2 description package).\n\n\`\`\`bash\ncolcon build --packages-select ${packageName}\nsource install/setup.bash\nros2 launch ${packageName} display.launch.py\n\`\`\`\n\nURDF includes \`<ros2_control>\` mock hardware interfaces and \`config/ros2_controllers.yaml\`.\n` },
    { path: `${prefix}${urdfRelative}`, data: urdf },
    ...meshes.map((mesh) => ({ path: `${prefix}meshes/${mesh.fileName}`, data: mesh.data })),
    { path: `${prefix}config/ros2_controllers.yaml`, data: controllerConfig(robot) },
    { path: `${prefix}launch/display.launch.py`, data: displayLaunch(packageName, urdfRelative) },
    { path: `${prefix}rviz/view_robot.rviz`, data: rvizConfig(robot.name) },
  ];
  return {
    packageName,
    slug,
    files,
    urdf,
    meshCount: meshes.length,
  };
}

/** Build a ROS 2 description package archive with URDF, meshes, ros2_control, launch, and RViz config. */
export function exportRos2Package(robot: RoboticsProject): Ros2PackageExport {
  const pkg = exportRos2PackageFiles(robot);
  return { ...pkg, zip: writeZip(pkg.files) };
}

/** Parse our embedded metadata comment (if present) from URDF source. */
export function parseUrdfMetadataComment(source: string): UrdfExportMetadata | null {
  const escaped = URDF_METADATA_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`<!--\\s*${escaped}([A-Za-z0-9+/=]+)\\s*-->`).exec(source);
  if (!match) return null;
  try {
    const json = new TextDecoder().decode(decodeBase64(match[1]!));
    const parsed = JSON.parse(json) as Partial<UrdfExportMetadata>;
    if (!parsed || typeof parsed !== "object" || parsed.version !== URDF_METADATA_VERSION) return null;
    if (!parsed.homeDeg || typeof parsed.homeDeg !== "object" || Array.isArray(parsed.homeDeg)) return null;
    if (!parsed.actuators || typeof parsed.actuators !== "object" || Array.isArray(parsed.actuators)) return null;
    return parsed as UrdfExportMetadata;
  } catch {
    return null;
  }
}

export function isKnownMaterialName(value: string | undefined): value is MaterialId {
  return value !== undefined && isMaterialId(value);
}
