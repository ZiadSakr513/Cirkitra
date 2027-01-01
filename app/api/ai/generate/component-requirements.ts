import { isBoardType } from "../../../../lib/circuit/boards.ts";
import type { ComponentDefinition } from "../../../../lib/circuit/catalog.ts";
import { negatesPartName } from "../../../../lib/circuit/negation.ts";
import {
  isRobotArmRequest,
  requestedRobotArmJointCount,
  requestedRobotArmServoCount,
  ROBOT_ARM_SERVO_TYPES,
} from "../../../../lib/circuit/robot-arm.ts";
import {
  isQuadrupedRequest,
  requestedQuadrupedServoCount,
  QUADRUPED_SERVO_TYPES,
} from "../../../../lib/circuit/quadruped.ts";

const GENERIC_ALIASES = new Set([
  "sensor", "sensors", "pressure", "temperature", "humidity", "mux", "multiplexer",
  "wireless", "radio", "i2c", "spi", "uart", "module", "chip", "driver", "motor driver",
  "motor drivers", "h bridge", "h bridges", "battery", "power",
]);
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const LOGIC_GATE_OPERATORS: Record<string, string> = {
  "logic-and": "and",
  "logic-or": "or",
  "logic-xor": "xor",
  "logic-nand": "nand",
  "logic-nor": "nor",
  "logic-not": "not",
};
const normalize = (value: string) => value.toLowerCase()
  .replace(/[µμ]/g, "u")
  .replace(/(\d)\s+(?=u?f\b)/g, "$1")
  .replace(/[^a-z0-9]+/g, " ").trim();
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True for requests like "add potentiometers for each servo". */
export function requestsPotentiometerPerServo(prompt: string): boolean {
  const normalized = ` ${normalize(prompt)} `;
  return /\b(?:potentiometers?|pots?)\b[^.]{0,70}\b(?:for\s+)?(?:each|every|all)\b[^.]{0,40}\bservos?\b/.test(normalized)
    || /\b(?:each|every|all)\b[^.]{0,30}\bservos?\b[^.]{0,50}\b(?:potentiometers?|pots?)\b/.test(normalized)
    || /\b(?:potentiometer|pot)\s+per\s+servo\b/.test(normalized);
}

function explicitlyRequestsLogicGate(componentId: string, prompt: string): boolean {
  const operator = LOGIC_GATE_OPERATORS[componentId];
  if (!operator) return true;
  const escapedOperator = escapeRegex(operator);
  const explicitGate = new RegExp(
    `\\b(?:(?:add|include|place|use|insert|connect|wire|need|want)\\s+(?:(?:a|an|the|one|two|three|four|five|\\d+)\\s+)?|(?:a|an|the|one|two|three|four|five|\\d+)\\s+)(?:logic\\s+)?${escapedOperator}\\s+(?:logic\\s+)?gate\\b`,
  );
  const namedLogic = new RegExp(`\\b(?:logic|logical)\\s+${escapedOperator}(?:\\s+gate)?\\b`);
  return explicitGate.test(prompt) || namedLogic.test(prompt);
}

/** Count explicitly requested part instances without treating board-model and
 * addressable-strip pixel numbers as separate hardware. */
export function requestedComponentCounts(prompt: string, definitions: readonly ComponentDefinition[]): Map<string, number> {
  const normalizedPrompt = ` ${normalize(prompt)} `;
  const namedParts = definitions.map(part => ({
    id: part.id,
    names: [part.id, part.displayName, ...(part.requestAliases ?? []), ...(part.metadata?.aliases ?? [])].map(normalize),
  }));
  const explicitlyNamesIdealMosfet = /\bideal\s+(?:n\s+)?mosfet\b|\bideal\s+n\s+mos\s+switch\b/.test(normalizedPrompt);
  const explicitlyNames2n7000 = /\b2n7000\b/.test(normalizedPrompt);
  const explicitlyNamesTsop = /\btsop4838\b/.test(normalizedPrompt);
  const explicitlyNamesVs1838 = /\bvs1838b\b/.test(normalizedPrompt);
  const explicitlyNamesBme280Breakout = /\b(?:gy bme\s*p?280|bme280 breakout|bme280 module)\b/.test(normalizedPrompt);
  const mentionsAddressableLedStrip = /\b(?:ws2812[a-z0-9]*|neopixel|addressable|pixel)\b[\s\S]{0,48}\bstrip\b/.test(normalizedPrompt);
  const counts = new Map<string, number>();
  for (const definition of definitions) {
    if (isBoardType(definition.id)) continue;
    const definitionNames = [definition.id, definition.displayName, ...(definition.requestAliases ?? []), ...(definition.metadata?.aliases ?? [])]
      .map(normalize)
      .filter((name) => name.length > 2);
    if (definitionNames.some((name) => negatesPartName(prompt, name))) continue;
    if (definition.id === "bme280" && explicitlyNamesBme280Breakout) continue;
    if (definition.id === "n-mosfet-2n7000" && explicitlyNamesIdealMosfet && !explicitlyNames2n7000) continue;
    if (definition.id === "ideal-mosfet" && explicitlyNames2n7000 && !explicitlyNamesIdealMosfet) continue;
    if (definition.id === "tsop4838-ir-receiver" && explicitlyNamesVs1838 && !explicitlyNamesTsop) continue;
    if (definition.id === "vs1838b-ir-receiver-module" && explicitlyNamesTsop && !explicitlyNamesVs1838) continue;
    if (definition.id === "vs1838b-ir-receiver-module" && !explicitlyNamesTsop && !explicitlyNamesVs1838
      && /\b(?:ir|infrared)\s+receivers?\b/.test(normalizedPrompt) && !/\bmodule\b/.test(normalizedPrompt)) continue;
    if (definition.id in LOGIC_GATE_OPERATORS && !explicitlyRequestsLogicGate(definition.id, normalize(prompt))) continue;
    if (definition.id === "ground" && !/(?:\b(?:ground|gnd)\s+(?:symbol|component|part)\b|\b(?:add|include|place)\s+(?:(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+)?(?:ground|gnd)\b)/i.test(normalizedPrompt)) continue;
    const names = [definition.id, definition.displayName, ...(definition.requestAliases ?? []), ...(definition.metadata?.aliases ?? [])]
      .map(normalize)
      .filter(name => name.length > 2 && !GENERIC_ALIASES.has(name));
    if (definition.id === "led" && /\b(?:built in|on board|onboard|integrated)\s+(?:status\s+)?led\b/.test(normalizedPrompt)) continue;
    let matchedName: string | undefined;
    let matchedPrompt = normalizedPrompt;
    for (const name of names.sort((a, b) => b.length - a.length)) {
      if (!normalizedPrompt.includes(` ${name} `) && !normalizedPrompt.includes(` ${name}s `)) continue;
      // A model's full name owns its embedded generic alias. Keep separately
      // requested generic parts, but do not add a second part for that alias.
      const specificNames = namedParts.filter(part => part.id !== definition.id)
        .flatMap(part => part.names)
        .filter(specific => specific.length > name.length && ` ${specific} `.includes(` ${name} `));
      const candidatePrompt = specificNames.reduce((text, specific) => text.replace(
        new RegExp(`\\b${escapeRegex(specific).replace(/\ /g, "\\s+")}s?\\b`, "g"),
        match => " ".repeat(match.length),
      ), normalizedPrompt);
      if (candidatePrompt.includes(` ${name} `) || candidatePrompt.includes(` ${name}s `)) {
        matchedName = name;
        matchedPrompt = candidatePrompt;
        break;
      }
    }
    if (!matchedName) continue;
    if (definition.id === "led" && /\brgb\s+led\b/.test(normalizedPrompt)
      && !/\b(?:separate|additional|discrete|another)\b[\s\S]{0,24}\bled\b/.test(normalizedPrompt)) continue;
    const escapedName = escapeRegex(matchedName).replace(/\ /g, "\\s+");
    const quantity = new RegExp(`(?:^|\\s)(\\d+|${Object.keys(NUMBER_WORDS).join("|")})\\s+(?:x\\s+)?${escapedName}s?(?:\\s|$)`, "i").exec(matchedPrompt);
    const parsedQuantity = quantity ? Number(quantity[1]) || NUMBER_WORDS[quantity[1].toLowerCase()] || 1 : 1;
    const quantityPosition = quantity ? normalizedPrompt.indexOf(quantity[1], quantity.index + 1) : -1;
    if (definition.id === "led" && mentionsAddressableLedStrip && quantityPosition < 0
      && !/\b(?:status|indicator|standalone|discrete|separate|additional)\s+leds?\b/.test(normalizedPrompt)) continue;
    if (definition.id === "led" && quantityPosition >= 0) {
      const clauseStart = Math.max(
        normalizedPrompt.lastIndexOf(",", quantityPosition),
        normalizedPrompt.lastIndexOf(" and ", quantityPosition),
        normalizedPrompt.lastIndexOf(";", quantityPosition),
      ) + 1;
      const precedingClause = normalizedPrompt.slice(clauseStart, quantityPosition);
      if (/\b(?:ws2812[a-z0-9]*|neopixel|addressable|led|pixel)\b[\s\S]{0,50}\b(?:led\s+)?strip\b/.test(precedingClause)) continue;
    }
    const appearsInsideModelNumber = quantityPosition >= 0 && definitions.some(part => {
      const digitNames = [part.id, part.displayName, ...(part.metadata?.aliases ?? [])]
        .map(normalize)
        .filter(name => /\d/.test(name));
      return digitNames.some(name => {
        let searchFrom = 0;
        while (true) {
          const namePosition = normalizedPrompt.indexOf(name, searchFrom);
          if (namePosition < 0) return false;
          if (quantityPosition >= namePosition && quantityPosition < namePosition + name.length) return true;
          searchFrom = namePosition + name.length;
        }
      });
    });
    counts.set(definition.id, Math.max(counts.get(definition.id) ?? 0, appearsInsideModelNumber || parsedQuantity > 100 ? 1 : parsedQuantity));
  }

  if (/\bcapacitors?\b/.test(normalizedPrompt)
    && !counts.has("capacitor-1uf") && !counts.has("electrolytic-capacitor-100uf")) {
    const defaultCapacitor = /\b(?:bulk|electrolytic|smoothing|reservoir)\s+capacitor\b/.test(normalizedPrompt)
      ? "electrolytic-capacitor-100uf"
      : "capacitor-1uf";
    if (definitions.some(definition => definition.id === defaultCapacitor)) counts.set(defaultCapacitor, 1);
  }

  const explicitStandaloneMotorSupply = /\b(?:(?:separate|external|regulated|bench|adjustable|dedicated)\s+){1,3}(?:(?:dc|motor|fan|actuator|power)\s+){0,3}(?:power\s+)?supply\b|\b(?:motor|fan|actuator)\s+(?:power\s+)?supply\b/.test(normalizedPrompt);
  if (requestsPotentiometerPerServo(prompt)) {
    const explicitServoCounts = counts.get("servo") ?? counts.get("sg90-servo") ?? counts.get("mg996r-servo");
    if (explicitServoCounts && explicitServoCounts > 1) counts.set("potentiometer", Math.max(counts.get("potentiometer") ?? 0, explicitServoCounts));
  }
  if (definitions.some(definition => definition.id === "dc-supply")
    && (/\b(?:(?:separate|external|regulated|bench)\s+)*(?:5v|5\s+v|five\s+volt)(?:\s+dc)?\s+(?:power\s+)?supply\b|\b(?:separate|external|bench)\s+(?:dc|regulated)\s+power\s+supply\b/.test(normalizedPrompt)
      || explicitStandaloneMotorSupply)) {
    counts.set("dc-supply", Math.max(counts.get("dc-supply") ?? 0, 1));
  }

  if (isQuadrupedRequest(prompt)) {
    const availableServoIds = definitions
      .map(definition => definition.id)
      .filter(id => (QUADRUPED_SERVO_TYPES as readonly string[]).includes(id));
    const mentionedSpecific = availableServoIds.filter(id =>
      id === "mg996r-servo" ? /\bmg996r\b/.test(normalizedPrompt)
        : id === "sg90-servo" ? /\bsg90\b/.test(normalizedPrompt)
          : false,
    );
    if (availableServoIds.length && mentionedSpecific.length <= 1) {
      const servoCount = requestedQuadrupedServoCount(prompt);
      const existingCounts = availableServoIds.filter(id => (counts.get(id) ?? 0) > 0);
      const chosen = mentionedSpecific.length
        ? mentionedSpecific
        : existingCounts.length === 1
          ? existingCounts
          : availableServoIds.includes("servo")
            ? ["servo"]
            : [availableServoIds[0]!];
      for (const id of availableServoIds) {
        if (!chosen.includes(id)) counts.delete(id);
      }
      if (servoCount !== undefined) {
        for (const id of chosen) counts.set(id, servoCount);
      }
    }
  } else if (isRobotArmRequest(prompt)) {
    const availableServoIds = definitions
      .map(definition => definition.id)
      .filter(id => (ROBOT_ARM_SERVO_TYPES as readonly string[]).includes(id));
    const mentionedSpecific = availableServoIds.filter(id =>
      id === "mg996r-servo" ? /\bmg996r\b/.test(normalizedPrompt)
        : id === "sg90-servo" ? /\bsg90\b/.test(normalizedPrompt)
          : false,
    );
    if (availableServoIds.length && mentionedSpecific.length <= 1) {
      const explicitServoCount = requestedRobotArmServoCount(prompt);
      const jointCount = requestedRobotArmJointCount(prompt);
      if (explicitServoCount !== undefined) {
        const chosen = mentionedSpecific.length
          ? mentionedSpecific
          : availableServoIds.includes("servo")
            ? ["servo"]
            : [availableServoIds[0]!];
        for (const id of chosen) counts.set(id, explicitServoCount);
      } else if (jointCount !== undefined) {
        const existingServoCounts = availableServoIds.filter(id => (counts.get(id) ?? 0) > 0);
        const targets = existingServoCounts.length
          ? existingServoCounts
          : availableServoIds.includes("servo")
            ? ["servo"]
            : [availableServoIds[0]!];
        for (const id of targets) counts.set(id, jointCount);
      }
    }
  }
  return counts;
}
