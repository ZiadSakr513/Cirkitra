import test from "node:test";
import assert from "node:assert/strict";

import {
  isLocalPreviewEnabled,
  isLocalPreviewHostHeader,
  isLocalPreviewRequest,
  localPreviewUserId,
} from "./local-preview.ts";

function withEnvironment(values: Record<string, string | undefined>, run: () => void) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("local preview stays disabled unless explicitly enabled outside production", () => {
  withEnvironment({ NODE_ENV: "development", CIRKITRA_LOCAL_PREVIEW: undefined }, () => {
    assert.equal(isLocalPreviewEnabled(), false);
    assert.equal(isLocalPreviewRequest(new Request("http://localhost:3000/studio", { headers: { host: "localhost:3000" } })), false);
    assert.equal(isLocalPreviewHostHeader("localhost:3000"), false);
  });
  withEnvironment({ NODE_ENV: "production", CIRKITRA_LOCAL_PREVIEW: "true" }, () => {
    assert.equal(isLocalPreviewEnabled(), false);
    assert.equal(isLocalPreviewRequest(new Request("http://localhost:3000/studio", { headers: { host: "localhost:3000" } })), false);
    assert.equal(isLocalPreviewHostHeader("localhost:3000"), false);
  });
});

test("local preview only accepts loopback URLs and Host headers", () => {
  withEnvironment({ NODE_ENV: "development", CIRKITRA_LOCAL_PREVIEW: "true" }, () => {
    assert.equal(isLocalPreviewRequest(new Request("http://localhost:3000/studio", { headers: { host: "localhost:3000" } })), true);
    assert.equal(isLocalPreviewRequest(new Request("http://127.0.0.1:3000/studio", { headers: { host: "127.0.0.1:3000" } })), true);
    assert.equal(isLocalPreviewRequest(new Request("http://[::1]:3000/studio", { headers: { host: "[::1]:3000" } })), true);
    assert.equal(isLocalPreviewRequest(new Request("http://192.168.1.20:3000/studio", { headers: { host: "192.168.1.20:3000" } })), false);
    assert.equal(isLocalPreviewRequest(new Request("http://localhost:3000/studio", { headers: { host: "evil.example" } })), false);
    assert.equal(isLocalPreviewRequest(new Request("https://cirkitra.example/studio", { headers: { host: "cirkitra.example" } })), false);
    assert.equal(isLocalPreviewHostHeader("localhost:3000"), true);
    assert.equal(isLocalPreviewHostHeader("192.168.1.20:3000"), false);
    assert.equal(isLocalPreviewHostHeader("localhost@evil.example"), false);
  });
});

test("local preview maps to the configured owner account or a local placeholder", () => {
  withEnvironment({ CIRKITRA_OWNER_UID: "owner-uid-123" }, () => {
    assert.equal(localPreviewUserId(), "owner-uid-123");
  });
  withEnvironment({ CIRKITRA_OWNER_UID: "  " }, () => {
    assert.equal(localPreviewUserId(), "local-preview");
  });
});
