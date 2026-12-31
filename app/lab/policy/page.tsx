"use client";

import dynamic from "next/dynamic";

const PolicyPreview = dynamic(() => import("./policy-preview"), {
  ssr: false,
  loading: () => <div style={{ padding: 24, color: "#dbe5ee", background: "#070c12", height: "100vh" }}>Loading policy playback…</div>,
});

export default function PolicyLabPage() {
  return <PolicyPreview />;
}
