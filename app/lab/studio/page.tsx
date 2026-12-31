import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { createDefaultBlinkProject } from "../../../lib/circuit/default-project.ts";
import { ARM_4DOF_GRIPPER } from "../../../lib/robotics/fixtures.ts";
import { CircuitStudio } from "../../studio";

export const metadata: Metadata = {
  title: "Studio Robot Preview (dev only) | Cirkitra",
  robots: { index: false, follow: false },
};

export default function StudioRobotPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  const base = createDefaultBlinkProject();
  const initialProject = {
    ...base,
    id: "dev-robot-studio-preview",
    name: "3D Robot Preview (dev)",
    robotics: structuredClone(ARM_4DOF_GRIPPER),
  };
  return (
    <CircuitStudio
      initialProject={initialProject}
      projectUpdatedAt={new Date(0).toISOString()}
      userId="dev-robot-preview"
    />
  );
}
