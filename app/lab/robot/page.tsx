import type { Metadata } from "next";
import { notFound } from "next/navigation";

import RobotFixturePreview from "./robot-fixture-preview";

export const metadata: Metadata = {
  title: "Robot Preview Lab (dev only) | Cirkitra",
  robots: { index: false, follow: false },
};

export default function RobotPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <RobotFixturePreview />;
}
