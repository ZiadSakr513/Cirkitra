import { isRobotArmRequest } from "./robot-arm.ts";

export const QUADRUPED_SERVO_TYPES = ["servo", "sg90-servo", "mg996r-servo"] as const;

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

/** True when the request describes a four-legged / walking robot rather than an arm. */
export function isQuadrupedRequest(prompt: string): boolean {
  if (isRobotArmRequest(prompt)) return false;
  if (/\b(?:quadruped(?:al)?|four[\s-]?leg(?:ged)?|4[\s-]?leg(?:ged)?|robot\s+dog|legged\s+robot)\b/i.test(prompt)) return true;
  return /\b(?:robot|quadruped|walker)\b[^.]{0,50}\b(?:walk(?:s|ing)?|crawl(?:s|ing)?|trot(?:s|ting)?)\b/i.test(prompt);
}

/**
 * Servo count for a quadruped build: four legs x two joints = 8 servos by
 * default, or the explicitly requested count when the prompt states one.
 */
export function requestedQuadrupedServoCount(prompt: string): number | undefined {
  if (!isQuadrupedRequest(prompt)) return undefined;
  const normalized = prompt.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const match = /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:(?:sg90|mg996r|micro|hobby|generic)\s+)?servos?\b/.exec(normalized);
  if (!match) return 8;
  const raw = match[1]!;
  const count = /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw] ?? 8;
  if (!Number.isFinite(count) || count < 1 || count > 24) return 8;
  return count;
}
