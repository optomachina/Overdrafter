/**
 * A small, strict XML reader for the well-formed documents stored inside SOLIDWORKS files.
 *
 * It exists so the file reader needs no new dependency and so untrusted input cannot expand
 * entities: DOCTYPE and ENTITY declarations are rejected, only the five predefined entities and
 * numeric character references are decoded, and depth and node counts are capped.
 */

export type XmlElement = {
  /** The tag name without any namespace prefix. */
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  /** Concatenated character data directly inside this element (not inside children). */
  text: string;
};

export class XmlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XmlParseError";
  }
}

export type XmlLimits = { maxDepth: number; maxNodes: number };

const DEFAULT_LIMITS: XmlLimits = { maxDepth: 128, maxNodes: 2_000_000 };

const NAMED_ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeEntities(value: string): string {
  if (!value.includes("&")) {
    return value;
  }
  return value.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,4});/g, (match, body: string) => {
    if (body.startsWith("#x")) {
      return safeCodePoint(Number.parseInt(body.slice(2), 16), match);
    }
    if (body.startsWith("#")) {
      return safeCodePoint(Number.parseInt(body.slice(1), 10), match);
    }
    return NAMED_ENTITIES[body] ?? match;
  });
}

function safeCodePoint(code: number, fallback: string): string {
  if (!Number.isInteger(code) || code < 0x20 && code !== 9 && code !== 10 && code !== 13) {
    return fallback;
  }
  if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
    return fallback;
  }
  return String.fromCodePoint(code);
}

function localName(qualified: string): string {
  const colon = qualified.indexOf(":");
  return colon >= 0 ? qualified.slice(colon + 1) : qualified;
}

const NAME_CHAR = /[^\s/>=]/;

/** Parses one XML document and returns its root element. Throws XmlParseError on anything unexpected. */
export function parseXml(source: string, limits: Partial<XmlLimits> = {}): XmlElement {
  const { maxDepth, maxNodes } = { ...DEFAULT_LIMITS, ...limits };
  let text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  text = text.replace(/^\s+/, "");
  let pos = 0;
  let nodes = 0;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  const fail = (message: string): never => {
    throw new XmlParseError(`${message} at offset ${pos}`);
  };

  while (pos < text.length) {
    const lt = text.indexOf("<", pos);
    if (lt < 0) {
      const rest = text.slice(pos);
      if (rest.trim() !== "") {
        if (stack.length === 0) fail("Text outside the root element");
        stack[stack.length - 1]!.text += decodeEntities(rest);
      }
      pos = text.length;
      break;
    }
    if (lt > pos) {
      const chunk = text.slice(pos, lt);
      if (stack.length > 0) {
        stack[stack.length - 1]!.text += decodeEntities(chunk);
      } else if (chunk.trim() !== "") {
        fail("Text outside the root element");
      }
    }
    pos = lt;
    if (text.startsWith("<!--", pos)) {
      const end = text.indexOf("-->", pos + 4);
      if (end < 0) fail("Unterminated comment");
      pos = end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", pos)) {
      const end = text.indexOf("]]>", pos + 9);
      if (end < 0) fail("Unterminated CDATA");
      if (stack.length === 0) fail("CDATA outside the root element");
      stack[stack.length - 1]!.text += text.slice(pos + 9, end);
      pos = end + 3;
      continue;
    }
    if (text.startsWith("<?", pos)) {
      const end = text.indexOf("?>", pos + 2);
      if (end < 0) fail("Unterminated processing instruction");
      pos = end + 2;
      continue;
    }
    if (text.startsWith("<!", pos)) {
      fail("DOCTYPE and ENTITY declarations are not allowed");
    }
    if (text.startsWith("</", pos)) {
      const end = text.indexOf(">", pos + 2);
      if (end < 0) fail("Unterminated closing tag");
      const closing = localName(text.slice(pos + 2, end).trim());
      const open = stack.pop();
      if (!open || open.name !== closing) fail(`Mismatched closing tag </${closing}>`);
      pos = end + 1;
      continue;
    }

    // Opening tag.
    pos += 1;
    const nameStart = pos;
    while (pos < text.length && NAME_CHAR.test(text[pos]!)) pos += 1;
    if (pos === nameStart) fail("Empty tag name");
    const element: XmlElement = {
      name: localName(text.slice(nameStart, pos)),
      attributes: {},
      children: [],
      text: "",
    };
    nodes += 1;
    if (nodes > maxNodes) fail("Too many elements");
    let selfClosing = false;
    for (;;) {
      while (pos < text.length && /\s/.test(text[pos]!)) pos += 1;
      if (pos >= text.length) fail("Unterminated tag");
      const ch = text[pos]!;
      if (ch === ">") {
        pos += 1;
        break;
      }
      if (ch === "/") {
        if (text[pos + 1] !== ">") fail("Malformed self-closing tag");
        selfClosing = true;
        pos += 2;
        break;
      }
      const attrStart = pos;
      while (pos < text.length && NAME_CHAR.test(text[pos]!)) pos += 1;
      if (pos === attrStart) fail("Malformed attribute");
      const rawAttrName = text.slice(attrStart, pos);
      const attrName = localName(rawAttrName);
      while (pos < text.length && /\s/.test(text[pos]!)) pos += 1;
      if (text[pos] !== "=") fail("Attribute without a value");
      pos += 1;
      while (pos < text.length && /\s/.test(text[pos]!)) pos += 1;
      const quote = text[pos];
      if (quote !== '"' && quote !== "'") fail("Unquoted attribute value");
      const valueEnd = text.indexOf(quote, pos + 1);
      if (valueEnd < 0) fail("Unterminated attribute value");
      const value = text.slice(pos + 1, valueEnd);
      if (value.includes("<")) fail("Attribute value contains <");
      // xmlns declarations are namespace plumbing, not data.
      if (rawAttrName !== "xmlns" && !rawAttrName.startsWith("xmlns:")) {
        element.attributes[attrName] = decodeEntities(value);
      }
      pos = valueEnd + 1;
    }

    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(element);
    } else if (root) {
      fail("More than one root element");
    } else {
      root = element;
    }
    if (!selfClosing) {
      if (stack.length + 1 > maxDepth) fail("Elements nested too deeply");
      stack.push(element);
    }
  }

  if (stack.length > 0) fail("Unclosed element");
  if (!root) fail("No root element");
  return root as XmlElement;
}

/** Depth-first walk over an element and all its descendants. */
export function* walkXml(element: XmlElement): Generator<XmlElement> {
  const pending: XmlElement[] = [element];
  while (pending.length > 0) {
    const current = pending.pop()!;
    yield current;
    for (let index = current.children.length - 1; index >= 0; index -= 1) {
      pending.push(current.children[index]!);
    }
  }
}
