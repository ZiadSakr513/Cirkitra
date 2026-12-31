import { readFile, writeFile } from "node:fs/promises";

import { runHeadlessSimulation } from "../lib/robotics/headless.ts";
import type { RoboticsProject } from "../lib/robotics/schema.ts";

function usage(): string {
  return `Usage: node --experimental-transform-types scripts/robot-simulate.ts <project-or-robot.json> [options]

Runs Cirkitra's MuJoCo physics session without a browser and prints deterministic JSON.

Options:
  --sequence <file>   JSON target sequence: { steps, targets, enabled, servoPower, sampleSteps, includeBodies }
                      or segmented { segments: [{ steps, targets?, enabled?, servoPower? }] }
  --steps <n>         Steps for a simple home/target hold run (default ${1000})
  --targets <json>    Inline target object, e.g. '{"waist": 30, "shoulder": -15}'
  --samples <list>    Comma-separated step numbers to sample, e.g. 0,250,500
  --bodies            Include link body poses in samples/final output
  --out <file>        Write JSON to a file instead of stdout
  --help              Show this help

Input may be a Cirkitra project with a "robotics" field, a generated envelope
with project.robotics, or a standalone RoboticsProject with links/joints.`;
}

function parseArgs(argv: string[]) {
  const options: {
    input?: string;
    sequence?: string;
    out?: string;
    steps?: number;
    targets?: string;
    samples?: string;
    bodies: boolean;
    help: boolean;
  } = { bodies: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--bodies") {
      options.bodies = true;
    } else if (arg === "--sequence" || arg === "--out" || arg === "--steps" || arg === "--targets" || arg === "--samples") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${arg} requires a value.`);
      index += 1;
      if (arg === "--sequence") options.sequence = value;
      else if (arg === "--out") options.out = value;
      else if (arg === "--targets") options.targets = value;
      else if (arg === "--samples") options.samples = value;
      else if (arg === "--steps") {
        const steps = Number(value);
        if (!Number.isInteger(steps) || steps < 0) throw new Error("--steps must be a non-negative integer.");
        options.steps = steps;
      }
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option ${arg}.`);
    } else if (!options.input) {
      options.input = arg;
    } else {
      throw new Error(`Unexpected positional argument ${arg}.`);
    }
  }
  if (!options.help && !options.input) throw new Error("An input project or robot JSON file is required.");
  return options;
}

function extractRobot(value: unknown): RoboticsProject {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (record.robotics && typeof record.robotics === "object") return record.robotics as RoboticsProject;
    if (record.project && typeof record.project === "object" && !Array.isArray(record.project)) {
      const nested = (record.project as Record<string, unknown>).robotics;
      if (nested && typeof nested === "object") return nested as RoboticsProject;
    }
    if (Array.isArray(record.links) && Array.isArray(record.joints)) return value as RoboticsProject;
  }
  throw new Error('Input JSON must be a project with "robotics", a generated envelope with project.robotics, or a RoboticsProject with links/joints.');
}

async function main(): Promise<void> {
  let options: ReturnType<typeof parseArgs>;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  try {
    const inputText = await readFile(options.input!, "utf8");
    let inputValue: unknown;
    try {
      inputValue = JSON.parse(inputText);
    } catch {
      throw new Error(`Input file ${options.input} is not valid JSON.`);
    }
    const robot = extractRobot(inputValue);

    let sequence: unknown;
    if (options.sequence) {
      if (options.steps !== undefined || options.targets !== undefined || options.samples !== undefined) {
        throw new Error("--sequence cannot be combined with --steps, --targets, or --samples.");
      }
      let sequenceText: string;
      try {
        sequenceText = await readFile(options.sequence, "utf8");
      } catch {
        throw new Error(`Could not read target sequence file ${options.sequence}.`);
      }
      try {
        sequence = JSON.parse(sequenceText);
      } catch {
        throw new Error(`Target sequence file ${options.sequence} is not valid JSON.`);
      }
      if (options.bodies) {
        if (typeof sequence !== "object" || sequence === null || Array.isArray(sequence)) {
          throw new Error("--bodies with --sequence requires a sequence object.");
        }
        sequence = { ...(sequence as Record<string, unknown>), includeBodies: true };
      }
    } else {
      const sequenceValue: Record<string, unknown> = { steps: options.steps ?? 1000 };
      if (options.targets !== undefined) {
        try {
          sequenceValue.targets = JSON.parse(options.targets);
        } catch {
          throw new Error("--targets must be valid JSON.");
        }
      }
      if (options.samples !== undefined) {
        const sampleSteps = options.samples.split(",").map((part) => Number(part.trim()));
        if (sampleSteps.some((value) => !Number.isInteger(value))) {
          throw new Error("--samples must be a comma-separated list of integers.");
        }
        sequenceValue.sampleSteps = sampleSteps;
      }
      if (options.bodies) sequenceValue.includeBodies = true;
      sequence = sequenceValue;
    }

    const result = await runHeadlessSimulation({ robot, sequence });
    const output = `${JSON.stringify(result, null, 2)}\n`;
    if (options.out) {
      await writeFile(options.out, output, "utf8");
    } else {
      process.stdout.write(output);
    }
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

void main();
