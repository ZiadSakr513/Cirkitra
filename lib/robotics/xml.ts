export class XmlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XmlParseError";
  }
}

export interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const NAME_START = /[A-Za-z_:]/;
const NAME_CHAR = /[A-Za-z0-9_.:-]/;

function assertValidCodePoint(value: number, source: string): string {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) throw new XmlParseError(`Invalid character reference in ${source}.`);
  try {
    return String.fromCodePoint(value);
  } catch {
    throw new XmlParseError(`Invalid character reference in ${source}.`);
  }
}

function decodeEntitiesStrict(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
    switch (entity) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return "\"";
      case "apos": return "'";
      default: {
        const value = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
        return assertValidCodePoint(value, entity);
      }
    }
  });
}

/** Parse a small XML document into a lightweight element tree. DTD/ENTITY declarations are rejected. */
export function parseXml(source: string, maxLength = 4_000_000): XmlElement {
  if (source.length > maxLength) throw new XmlParseError(`XML document exceeds the ${maxLength} character limit.`);
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) {
    throw new XmlParseError("XML documents with DOCTYPE or ENTITY declarations are not supported.");
  }
  let index = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const length = source.length;
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;

  const skipWhitespace = () => {
    while (index < length && /\s/.test(source[index]!)) index += 1;
  };
  const readName = (): string => {
    const start = index;
    if (index >= length || !NAME_START.test(source[index]!)) {
      throw new XmlParseError(`Expected an XML name at offset ${index}.`);
    }
    index += 1;
    while (index < length && NAME_CHAR.test(source[index]!)) index += 1;
    return source.slice(start, index);
  };
  const appendText = (text: string) => {
    if (!stack.length) {
      if (text.trim()) throw new XmlParseError("XML document has text outside the root element.");
      return;
    }
    stack[stack.length - 1]!.text += decodeEntitiesStrict(text);
  };

  while (index < length) {
    if (source.startsWith("<!--", index)) {
      const end = source.indexOf("-->", index + 4);
      if (end < 0) throw new XmlParseError("Unterminated XML comment.");
      index = end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", index)) {
      if (!stack.length) throw new XmlParseError("CDATA is only allowed inside the root element.");
      const end = source.indexOf("]]>", index + 9);
      if (end < 0) throw new XmlParseError("Unterminated CDATA section.");
      stack[stack.length - 1]!.text += source.slice(index + 9, end);
      index = end + 3;
      continue;
    }
    if (source.startsWith("<?", index)) {
      const end = source.indexOf("?>", index + 2);
      if (end < 0) throw new XmlParseError("Unterminated XML processing instruction.");
      index = end + 2;
      continue;
    }
    if (source.startsWith("</", index)) {
      index += 2;
      const name = readName();
      skipWhitespace();
      if (source[index] !== ">") throw new XmlParseError(`Expected ">" to close </${name}>.`);
      index += 1;
      const current = stack.pop();
      if (!current) throw new XmlParseError(`Unexpected closing tag </${name}>.`);
      if (current.name !== name) throw new XmlParseError(`Mismatched XML tags: <${current.name}> closed by </${name}>.`);
      continue;
    }
    if (source[index] === "<") {
      index += 1;
      const name = readName();
      const attributes: Record<string, string> = {};
      let selfClosing = false;
      while (index < length) {
        skipWhitespace();
        if (source.startsWith("/>", index)) {
          index += 2;
          selfClosing = true;
          break;
        }
        if (source[index] === ">") {
          index += 1;
          break;
        }
        const attributeName = readName();
        if (Object.hasOwn(attributes, attributeName)) {
          throw new XmlParseError(`Duplicate XML attribute "${attributeName}" on <${name}>.`);
        }
        skipWhitespace();
        if (source[index] !== "=") throw new XmlParseError(`Expected "=" after XML attribute "${attributeName}".`);
        index += 1;
        skipWhitespace();
        const quote = source[index];
        if (quote !== "\"" && quote !== "'") {
          throw new XmlParseError(`Expected a quoted value for XML attribute "${attributeName}".`);
        }
        index += 1;
        const valueStart = index;
        const valueEnd = source.indexOf(quote, index);
        if (valueEnd < 0) throw new XmlParseError(`Unterminated value for XML attribute "${attributeName}".`);
        const rawValue = source.slice(valueStart, valueEnd);
        if (rawValue.includes("<")) throw new XmlParseError(`Invalid "<" in XML attribute "${attributeName}".`);
        attributes[attributeName] = decodeEntitiesStrict(rawValue);
        index = valueEnd + 1;
      }
      if (index > length) throw new XmlParseError(`Unterminated start tag <${name}>.`);
      const element: XmlElement = { name, attributes, children: [], text: "" };
      if (stack.length) {
        stack[stack.length - 1]!.children.push(element);
      } else if (root) {
        throw new XmlParseError("XML document contains more than one root element.");
      } else {
        root = element;
      }
      if (!selfClosing) stack.push(element);
      continue;
    }
    const next = source.indexOf("<", index);
    const end = next < 0 ? length : next;
    appendText(source.slice(index, end));
    index = end;
  }

  if (stack.length) throw new XmlParseError(`Unclosed XML element <${stack[stack.length - 1]!.name}>.`);
  if (!root) throw new XmlParseError("XML document has no root element.");
  return root;
}

export function childElements(element: XmlElement, name?: string): XmlElement[] {
  return name ? element.children.filter((child) => child.name === name) : [...element.children];
}

export function firstChild(element: XmlElement, name: string): XmlElement | undefined {
  return element.children.find((child) => child.name === name);
}
