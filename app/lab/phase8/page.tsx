import type { Metadata } from "next";
import { notFound } from "next/navigation";

import {
  createRoboticsElectricalDemoProject,
  type RoboticsElectricalDemoScenario,
} from "../../../lib/robotics/demo-project.ts";
import { CircuitStudio } from "../../studio";
import DevCompileFallback from "../studio/dev-compile-fallback";

export const metadata: Metadata = {
  title: "Phase 8 Electrical Sim Lab (dev only) | Cirkitra",
  robots: { index: false, follow: false },
};

const SCENARIOS: readonly RoboticsElectricalDemoScenario[] = ["weak", "strong", "stall", "closed-loop"];

function resolveScenario(value: string | undefined): RoboticsElectricalDemoScenario {
  return SCENARIOS.includes(value as RoboticsElectricalDemoScenario)
    ? value as RoboticsElectricalDemoScenario
    : "weak";
}

export default async function Phase8ElectricalLabPage({
  searchParams,
}: {
  searchParams: Promise<{ scenario?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  const scenario = resolveScenario(params.scenario);
  const initialProject = {
    ...createRoboticsElectricalDemoProject(scenario),
    id: `dev-phase8-electrical-${scenario}`,
    name: `Phase 8 Electrical (${scenario}, dev)`,
  };
  return (
    <>
      <DevCompileFallback />
      <CircuitStudio
        initialProject={initialProject}
        projectUpdatedAt={new Date(0).toISOString()}
        userId={`dev-phase8-${scenario}`}
      />
    </>
  );
}
