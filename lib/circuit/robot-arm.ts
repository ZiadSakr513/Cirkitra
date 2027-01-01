const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

const NUMBER_TOKEN = "(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";

export const ROBOT_ARM_SERVO_TYPES = ["servo", "sg90-servo", "mg996r-servo"] as const;

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function parseCount(token: string): number | undefined {
  if (/^\d+$/.test(token)) {
    const value = Number(token);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  return NUMBER_WORDS[token.toLowerCase()];
}

function boundedArmCount(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  return Math.max(1, Math.min(12, Math.round(value)));
}

/** True when the request is for a robot arm / manipulator (including "6dof robot arm"). */
export function isRobotArmRequest(prompt: string): boolean {
  const normalized = normalize(prompt);
  if (/\b(?:robot(?:ic)?\s+arms?|arms?\s+robot|servo\s+arms?|manipulator)\b/.test(normalized)) return true;
  return new RegExp(`\\b${NUMBER_TOKEN}\\s*(?:dof|degrees?\\s+of\\s+freedom|axis|axes)\\s+arms?\\b`).test(normalized);
}

/** Parse an explicit robot-arm DOF/axis count such as "6dof", "6-DOF", "six-axis", or "6 degrees of freedom". */
export function requestedRobotArmJointCount(prompt: string): number | undefined {
  if (!isRobotArmRequest(prompt)) return undefined;
  const normalized = normalize(prompt);
  const matches = [
    new RegExp(`\\b(${NUMBER_TOKEN})\\s*(?:dof|degrees?\\s+of\\s+freedom|axis|axes)\\b`),
    new RegExp(`\\b(?:dof|degrees?\\s+of\\s+freedom)\\s*[:=]?\\s*(${NUMBER_TOKEN})\\b`),
  ];
  for (const pattern of matches) {
    const match = pattern.exec(normalized);
    if (!match) continue;
    const count = boundedArmCount(parseCount(match[1]!));
    if (count !== undefined) return count;
  }
  return undefined;
}

/** Parse an explicit robot-arm servo quantity such as "six MG996R servos" or "servos: 6". */
export function requestedRobotArmServoCount(prompt: string): number | undefined {
  if (!isRobotArmRequest(prompt)) return undefined;
  const normalized = normalize(prompt);
  const matches = [
    new RegExp(`\\b(${NUMBER_TOKEN})\\s+(?:x\\s+)?(?:(?:mg996r|sg90|hobby|generic|digital|micro|mini|rc)\\s+)*servos?\\b`),
    new RegExp(`\\bservos?\\s*(?:count\\s*)?[:=]\\s*(${NUMBER_TOKEN})\\b`),
  ];
  for (const pattern of matches) {
    const match = pattern.exec(normalized);
    if (!match) continue;
    const count = boundedArmCount(parseCount(match[1]!));
    if (count !== undefined) return count;
  }
  return undefined;
}
