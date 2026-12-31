import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { createRoboticsArmDemoProject } from "../../../lib/robotics/demo-project.ts";
import { CircuitStudio } from "../../studio";
import DevCompileFallback from "./dev-compile-fallback";

export const metadata: Metadata = {
  title: "Studio Robot Preview (dev only) | Cirkitra",
  robots: { index: false, follow: false },
};

export default function StudioRobotPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  const initialProject = {
    ...createRoboticsArmDemoProject(),
    id: "dev-robot-studio-preview",
    name: "3D Robot Preview (dev)",
  };
  return (
    <>
      <DevCompileFallback />
      <CircuitStudio
        initialProject={initialProject}
        projectUpdatedAt={new Date(0).toISOString()}
        userId="dev-robot-preview"
      />
    </>
  );
}
