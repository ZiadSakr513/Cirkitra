const normalize = (text: string) => text.toLowerCase()
  .replace(/[µμ]/g, "u")
  .replace(/don't/g, "dont")
  .replace(/(\d)\s+(?=u?f\b)/g, "$1")
  .replace(/[^a-z0-9]+/g, " ")
  .trim();

// Keep sentence punctuation so a negation like "not to an isolated ground
// symbol." cannot bleed into the next sentence's positive part requests.
const normalizeWithBoundaries = (text: string) => text.toLowerCase()
  .replace(/[µμ]/g, "u")
  .replace(/don't/g, "dont")
  .replace(/(\d)\s+(?=u?f\b)/g, "$1")
  .replace(/[)\]]/g, " . ")
  .replace(/[^a-z0-9.;,]+/g, " ")
  .replace(/\s+/g, " ")
  .trim();

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const NEGATION = "(?:do\\s+not|does\\s+not|don't|dont|doesn't|never|no|without|not|avoid|exclude|omit|skip|remove|delete|drop)";
const NEGATED_ACTION = "(?:(?:add|include|use|select|want|need|require|place|insert|put|allow)\\s+)?";
const NEGATED_CLAUSE = new RegExp(
  `(?:^|\\s)${NEGATION}\\s+${NEGATED_ACTION}(?!(?:only|just|less|more|fewer|greater|minimum|maximum|at\\s+least|wire|connect|attach|solder|mount|power|tie|route|join|share|supply|drive)\\b)([^.;,]{0,100})`,
  "g",
);

export const NEGATION_CONNECTORS = new Set([
  "a", "an", "the", "any", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "no", "not", "never", "without", "avoid", "exclude", "omit", "skip", "remove", "delete", "drop",
  "do", "does", "dont", "doesn't", "add", "include", "use", "select", "want", "need", "require",
  "place", "insert", "put", "allow",
  "or", "and", "nor", "extra", "additional", "more", "other", "any", "further", "spare",
]);

function matchesNameInClause(clause: string, value: string): boolean {
  const normalizedValue = normalize(value);
  if (!normalizedValue) return false;
  const phrase = escapeRegex(normalizedValue).replace(/\s+/g, "\\s+");
  const words = clause.split(/\s+/).filter(Boolean);
  for (let index = 0; index < words.length; index += 1) {
    const slice = words.slice(index).join(" ");
    const match = new RegExp(`^${phrase}(?:s|es)?(?=$|[\\s,])`).exec(slice);
    if (!match) continue;
    // A generic single-word alias ("servo") must not match inside a specific
    // compound ("mg996r servo"); require a connector/determiner before it.
    if (!normalizedValue.includes(" ") && index > 0) {
      const previous = words[index - 1]!.replace(/[^a-z0-9]/g, "");
      if (!NEGATION_CONNECTORS.has(previous)) continue;
    }
    const consumed = match[0].split(/\s+/).length;
    index += consumed - 1;
    return true;
  }
  return false;
}

/**
 * True when a part name or alias appears inside a negated clause such as
 * "no servos or motors", "without a gripper", or "do not add any servo".
 * Clauses stop at sentence punctuation and contrast words so "no BH1750, but
 * add a VEML7700" only negates the first part.
 */
export function negatesPartName(prompt: string, value: string): boolean {
  const normalizedPrompt = normalizeWithBoundaries(prompt);
  for (const match of normalizedPrompt.matchAll(NEGATED_CLAUSE)) {
    const clause = (match[1] ?? "").split(/\b(?:but|except|instead|however|then)\b/)[0] ?? "";
    if (matchesNameInClause(clause, value)) return true;
  }
  return false;
}

export { normalize as normalizePromptText };
