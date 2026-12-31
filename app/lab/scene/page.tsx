"use client";

import dynamic from "next/dynamic";

const ScenePreview = dynamic(() => import("./scene-preview"), {
  ssr: false,
  loading: () => <div style={{ padding: 24, color: "#dbe5ee", background: "#070c12", height: "100vh" }}>Loading scene preview…</div>,
});

export default function SceneLabPage() {
  return <ScenePreview />;
}
