import type { Metadata } from "next";
import { notFound } from "next/navigation";

import MuJoCoLab from "./mujoco-lab";

export const metadata: Metadata = {
  title: "MuJoCo Lab (dev only) | Cirkitra",
  robots: { index: false, follow: false },
};

export default function MuJoCoLabPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <MuJoCoLab />;
}
