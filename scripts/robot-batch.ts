import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import loadMujoco from "@mujoco/mujoco";

import { BATCH_LIMITS, runRobotBatch, validateBatchSpec, type RobotBatchSpec } from "../lib/robotics/batch.ts";
import type { MujocoRuntime } from "../lib/robotics/simulation.ts";

function usage(): string {
  return [
    "Usage: npm run robot-batch -- --spec <batch-spec.json> [--out <results.json>]",
    "",
    "Headless deterministic robot batch runner.",
    `Limits: <=${BATCH_LIMITS.maxSpecBytes} bytes spec, 1..${BATCH_LIMITS.maxJobs} jobs, 1..${BATCH_LIMITS.maxSteps} steps/job.`,
  ].join("\n");
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage());
    return 0;
  }
  let specPath: string | null = null;
  let outPath: string | null = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--spec") specPath = args[++i] ?? null;
    else if (args[i] === "--out") outPath = args[++i] ?? null;
    else {
      console.error(`Unknown argument "${args[i]}".\n${usage()}`);
      return 1;
    }
  }
  if (!specPath) {
    console.error(usage());
    return 1;
  }
  const absoluteSpec = resolve(specPath);
  let bytes: Buffer;
  try {
    bytes = readFileSync(absoluteSpec);
  } catch (error) {
    console.error(`Cannot read batch spec: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (bytes.byteLength > BATCH_LIMITS.maxSpecBytes) {
    console.error(`Batch spec is ${bytes.byteLength} bytes; the limit is ${BATCH_LIMITS.maxSpecBytes} bytes.`);
    return 1;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    console.error(`Batch spec is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const issues = validateBatchSpec(parsed);
  if (issues.length > 0) {
    for (const issue of issues) console.error(`${issue.path}: ${issue.message}`);
    return 1;
  }
  const mujoco = await loadMujoco();
  const result = runRobotBatch(mujoco as unknown as MujocoRuntime, parsed as RobotBatchSpec);
  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (outPath) {
    const absoluteOut = resolve(outPath);
    mkdirSync(dirname(absoluteOut), { recursive: true });
    writeFileSync(absoluteOut, text, "utf8");
    console.log(`robot-batch: ${result.passed}/${result.jobs} jobs passed -> ${absoluteOut}`);
  } else {
    process.stdout.write(text);
  }
  return result.failed === 0 ? 0 : 2;
}

main().then((code) => {
  process.exitCode = code;
}).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
