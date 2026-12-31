import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";

import { crc32, readZip, safeZipPath, writeZip, ZipError } from "./zip.ts";

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function u16(value: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, value, true);
  return b;
}

function u32(value: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, value, true);
  return b;
}

function buildZip(entries: Array<{ path: string; data: Uint8Array }>, method: 0 | 8 | number, flags = 0x0800): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.path);
    const payload = method === 8 ? new Uint8Array(deflateRawSync(entry.data)) : entry.data;
    const crc = crc32(entry.data);
    const local = concat([
      u32(0x04034b50), u16(20), u16(flags), u16(method), u16(0), u16(0x21),
      u32(crc), u32(payload.length), u32(entry.data.length), u16(name.length), u16(0), name, payload,
    ]);
    locals.push(local);
    centrals.push(concat([
      u32(0x02014b50), u16(20), u16(20), u16(flags), u16(method), u16(0), u16(0x21),
      u32(crc), u32(payload.length), u32(entry.data.length), u16(name.length), u16(0), u16(0),
      u16(0), u16(0), u32(0), u32(offset), name,
    ]));
    offset += local.length;
  }
  const central = concat(centrals);
  return concat([
    ...locals,
    central,
    concat([
      u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length),
      u32(central.length), u32(offset), u16(0),
    ]),
  ]);
}

test("writes deterministic stored ZIP archives that round-trip", async () => {
  const entries = [
    { path: "robot/urdf/arm.urdf", data: "<robot name=\"arm\"/>" },
    { path: "robot/meshes/part.stl", data: new Uint8Array([1, 2, 3, 4, 5]) },
    { path: "robot/README.md", data: "héllo\n" },
  ];
  const first = writeZip(entries);
  const second = writeZip([...entries]);
  assert.deepEqual(first, second, "archive bytes are deterministic");
  assert.equal(new DataView(first.buffer).getUint32(0, true), 0x04034b50);
  assert.equal(new DataView(first.buffer).getUint16(4 + 6, true), 0); // stored method
  const parsed = await readZip(first);
  assert.deepEqual([...parsed.keys()], entries.map((entry) => entry.path));
  assert.equal(new TextDecoder().decode(parsed.get(entries[0]!.path)), entries[0]!.data);
  assert.deepEqual([...parsed.get(entries[1]!.path)!], [1, 2, 3, 4, 5]);
  assert.equal(new TextDecoder().decode(parsed.get(entries[2]!.path)), entries[2]!.data);
  assert.throws(() => writeZip([{ path: "../escape.txt", data: "x" }]), ZipError);
  assert.throws(() => writeZip([{ path: "a.txt", data: "1" }, { path: "a.txt", data: "2" }]), /Duplicate/);
  assert.throws(() => writeZip([]), /at least one/);
});

test("reads deflate-compressed archives and validates CRC", async () => {
  const text = `<robot name="arm">${"<link name=\"base\"/>".repeat(30)}</robot>`;
  const entries = [{ path: "robot.urdf", data: new TextEncoder().encode(text) }];
  const archive = buildZip(entries, 8);
  const parsed = await readZip(archive);
  assert.equal(new TextDecoder().decode(parsed.get("robot.urdf")), text);
  const corrupted = archive.slice();
  corrupted[corrupted.length - 30] ^= 0xff;
  await assert.rejects(() => readZip(corrupted));
});

test("rejects unsafe paths, encrypted entries, unsupported methods, and limit violations", async () => {
  assert.equal(safeZipPath("a\\b\\c.txt"), "a/b/c.txt");
  for (const bad of ["/abs.txt", "../evil.txt", "a/../../evil.txt", "C:/evil.txt", "a\0b.txt", ""]) {
    assert.throws(() => safeZipPath(bad), ZipError, bad);
  }
  assert.throws(() => safeZipPath("x".repeat(301)), /too long/);

  const data = new TextEncoder().encode("hello world");
  const valid = buildZip([{ path: "a.txt", data }], 0);
  await assert.rejects(() => readZip(valid, { maxEntries: 0 }), /entries; the limit/);
  await assert.rejects(() => readZip(valid, { maxEntryBytes: 4 }), /entry limit/);
  await assert.rejects(() => readZip(valid, { maxTotalBytes: 4 }), /total limit/);
  await assert.rejects(() => readZip(buildZip([{ path: "a.txt", data }], 8), { maxEntryBytes: 4 }), /entry limit/);
  await assert.rejects(() => readZip(buildZip([{ path: "a.txt", data }], 99)), /unsupported compression method/);
  await assert.rejects(() => readZip(buildZip([{ path: "a.txt", data }], 0, 0x0801)), /Encrypted ZIP entries/);
  await assert.rejects(() => readZip(buildZip([{ path: "../evil.txt", data }], 0)), /traversal segment/);
  await assert.rejects(() => readZip(new Uint8Array([1, 2, 3])), /too small/);
  await assert.rejects(() => readZip(valid.slice(0, valid.length - 5)), ZipError);
});
