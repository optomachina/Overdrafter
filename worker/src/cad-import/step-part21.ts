/**
 * A small, bounded reader for ISO 10303-21 (STEP Part 21) exchange files.
 *
 * It indexes the DATA section without parsing every entity (large files hold millions), then parses
 * argument lists on demand. It never evaluates anything and never throws anything but `StepFormatError`.
 */

export class StepFormatError extends Error {
  constructor(
    readonly reason: "not_step" | "corrupt" | "limits_exceeded" | "unsupported_encoding",
    message: string,
  ) {
    super(message);
    this.name = "StepFormatError";
  }
}

export type StepEntityRef = {
  id: number;
  /** The entity's type name; "COMPLEX" for a multi-part entity written as `#1=(A() B())`. */
  type: string;
  /** Index of the first character after `=` (the type name or the opening parenthesis). */
  start: number;
  /** Index of the terminating semicolon. */
  end: number;
};

export type StepArg =
  | { k: "ref"; id: number }
  | { k: "str"; v: string }
  | { k: "list"; items: StepArg[] }
  | { k: "typed"; name: string; args: StepArg[] }
  | { k: "raw"; v: string };

export type StepEntity = { type: string; args: StepArg[]; subs?: Array<{ type: string; args: StepArg[] }> };

export type StepIndex = {
  text: string;
  schema: string | null;
  entities: Map<number, StepEntityRef>;
  /** Entity ids in file order. */
  order: number[];
};

export type StepScanLimits = { maxChars: number; maxEntities: number };

const MAX_ARG_DEPTH = 64;
const MAX_STRING_CHARS = 1024;

const isSpace = (code: number) => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
const isDigit = (code: number) => code >= 0x30 && code <= 0x39;
const isIdentChar = (code: number) =>
  (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || isDigit(code) || code === 0x5f || code === 0x2d;

/** Skips whitespace and `/* ... *\/` comments. */
function skipBlank(text: string, from: number): number {
  let i = from;
  for (;;) {
    while (i < text.length && isSpace(text.charCodeAt(i))) i += 1;
    if (text.charCodeAt(i) === 0x2f && text.charCodeAt(i + 1) === 0x2a) {
      const close = text.indexOf("*/", i + 2);
      if (close < 0) {
        throw new StepFormatError("corrupt", "A comment is not closed.");
      }
      i = close + 2;
      continue;
    }
    return i;
  }
}

/** Finds the `;` that ends the entity starting at `from`, skipping strings and comments. */
function findEntityEnd(text: string, from: number): number {
  let i = from;
  const n = text.length;
  while (i < n) {
    const code = text.charCodeAt(i);
    if (code === 0x3b) return i;
    if (code === 0x27) {
      // A doubled quote inside a string toggles out and straight back in, so a plain toggle is enough.
      const close = text.indexOf("'", i + 1);
      if (close < 0) throw new StepFormatError("corrupt", "A string is not closed.");
      i = close + 1;
      continue;
    }
    if (code === 0x2f && text.charCodeAt(i + 1) === 0x2a) {
      const close = text.indexOf("*/", i + 2);
      if (close < 0) throw new StepFormatError("corrupt", "A comment is not closed.");
      i = close + 2;
      continue;
    }
    i += 1;
  }
  throw new StepFormatError("corrupt", "The file ends inside an entity.");
}

/** After the DATA section, only END-ISO and non-geometry sections may follow; a second DATA section is refused, not skipped. */
function rejectLaterDataSections(text: string, from: number): void {
  let i = from;
  for (let sections = 0; sections < 64; sections += 1) {
    i = skipBlank(text, i);
    let k = i;
    while (isIdentChar(text.charCodeAt(k))) k += 1;
    const word = text.slice(i, k).toUpperCase();
    if (word === "") return;
    if (word === "DATA") {
      throw new StepFormatError("unsupported_encoding", "The file has more than one DATA section, which this reader does not read.");
    }
    if (word === "END") return;
    const end = text.indexOf("ENDSEC;", k);
    if (end < 0) return;
    i = end + 7;
  }
  throw new StepFormatError("unsupported_encoding", "The file has too many sections after DATA.");
}

export function indexStep(text: string, limits: StepScanLimits): StepIndex {
  if (text.length > limits.maxChars) {
    throw new StepFormatError("limits_exceeded", "The file is larger than the reader allows.");
  }
  let head = 0;
  if (text.charCodeAt(0) === 0xfeff) head = 1;
  head = skipBlank(text, head);
  if (text.slice(head, head + 13).toUpperCase() !== "ISO-10303-21;") {
    throw new StepFormatError("not_step", "The file does not start with ISO-10303-21;.");
  }
  const headerEnd = text.indexOf("ENDSEC;", head);
  if (headerEnd < 0) {
    throw new StepFormatError("corrupt", "The HEADER section is not closed.");
  }
  const schemaMatch = /FILE_SCHEMA\s*\(\s*\(\s*'((?:[^']|'')*)'/i.exec(text.slice(head, headerEnd));
  const dataMatch = /DATA\s*;/g;
  dataMatch.lastIndex = headerEnd + 7;
  const data = dataMatch.exec(text);
  if (!data) {
    throw new StepFormatError("corrupt", "There is no DATA section.");
  }

  const entities = new Map<number, StepEntityRef>();
  const order: number[] = [];
  let i = data.index + data[0].length;
  const n = text.length;
  for (;;) {
    i = skipBlank(text, i);
    if (i >= n) {
      throw new StepFormatError("corrupt", "The DATA section is not closed.");
    }
    const code = text.charCodeAt(i);
    if (code === 0x23 /* # */) {
      let j = i + 1;
      let id = 0;
      while (isDigit(text.charCodeAt(j)) && j - i < 12) {
        id = id * 10 + (text.charCodeAt(j) - 0x30);
        j += 1;
      }
      if (j === i + 1) throw new StepFormatError("corrupt", "An entity has no number.");
      j = skipBlank(text, j);
      if (text.charCodeAt(j) !== 0x3d /* = */) throw new StepFormatError("corrupt", `Entity #${id} has no "=".`);
      const start = skipBlank(text, j + 1);
      const end = findEntityEnd(text, start);
      let type: string;
      if (text.charCodeAt(start) === 0x28 /* ( */) {
        type = "COMPLEX";
      } else {
        let k = start;
        while (k < end && isIdentChar(text.charCodeAt(k))) k += 1;
        type = text.slice(start, k).toUpperCase();
        if (type === "") throw new StepFormatError("corrupt", `Entity #${id} has no type.`);
      }
      if (entities.has(id)) {
        throw new StepFormatError("corrupt", `Entity #${id} is defined twice.`);
      }
      if (entities.size >= limits.maxEntities) {
        throw new StepFormatError("limits_exceeded", "The file holds more entities than the reader allows.");
      }
      entities.set(id, { id, type, start, end });
      order.push(id);
      i = end + 1;
      continue;
    }
    if (text.startsWith("ENDSEC;", i)) {
      rejectLaterDataSections(text, i + 7);
      break;
    }
    throw new StepFormatError("corrupt", `Unexpected text in the DATA section at ${i}.`);
  }
  return { text, schema: schemaMatch ? schemaMatch[1]!.replace(/''/g, "'") : null, entities, order };
}

/** Decodes the `\X2\...\X0\`, `\X4\...\X0\`, `\X\hh`, `\S\c` and `\\\\` escapes and removes control characters. */
export function decodeStepString(raw: string): string {
  let out = raw.replace(/''/g, "'");
  if (out.includes("\\")) {
    out = out.replace(
      /\\X2\\((?:[0-9A-Fa-f]{4})+)\\X0\\|\\X4\\((?:[0-9A-Fa-f]{8})+)\\X0\\|\\X\\([0-9A-Fa-f]{2})|\\S\\(.)|\\\\/g,
      (_match, x2: string | undefined, x4: string | undefined, x: string | undefined, s: string | undefined) => {
        if (x2) {
          let text = "";
          for (let i = 0; i < x2.length; i += 4) text += String.fromCharCode(Number.parseInt(x2.slice(i, i + 4), 16));
          return text;
        }
        if (x4) {
          let text = "";
          for (let i = 0; i < x4.length; i += 8) {
            const point = Number.parseInt(x4.slice(i, i + 8), 16);
            text += point <= 0x10ffff ? String.fromCodePoint(point) : "";
          }
          return text;
        }
        if (x) return String.fromCharCode(Number.parseInt(x, 16));
        if (s) return String.fromCharCode(s.charCodeAt(0) + 128);
        return "\\";
      },
    );
  }
  let cleaned = "";
  for (let i = 0; i < out.length && cleaned.length < MAX_STRING_CHARS; i += 1) {
    const code = out.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += out[i];
  }
  return cleaned.trim();
}

/** Writes a string as a Part 21 string literal: quotes doubled, backslashes doubled, other characters as \X2\ or \X4\ escapes. */
export function encodeStepString(value: string): string {
  let out = "'";
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code === 0x27) out += "''";
    else if (code === 0x5c) out += "\\\\";
    else if (code >= 0x20 && code <= 0x7e) out += char;
    else if (code < 0x20 || code === 0x7f) out += "?";
    else if (code <= 0xffff) out += `\\X2\\${code.toString(16).toUpperCase().padStart(4, "0")}\\X0\\`;
    else out += `\\X4\\${code.toString(16).toUpperCase().padStart(8, "0")}\\X0\\`;
  }
  return `${out}'`;
}

/** Values parsed so far across all entities; shared so a file cannot allocate without bound. */
export type StepParseBudget = { values: number };

class ArgParser {
  constructor(
    private readonly text: string,
    public pos: number,
    private readonly end: number,
    private readonly budget?: StepParseBudget,
  ) {}

  private blank() {
    this.pos = skipBlank(this.text, this.pos);
  }

  parseList(depth: number): StepArg[] {
    if (depth > MAX_ARG_DEPTH) throw new StepFormatError("corrupt", "Arguments are nested too deeply.");
    this.blank();
    if (this.text.charCodeAt(this.pos) !== 0x28) throw new StepFormatError("corrupt", "Expected an argument list.");
    this.pos += 1;
    const items: StepArg[] = [];
    this.blank();
    if (this.text.charCodeAt(this.pos) === 0x29) {
      this.pos += 1;
      return items;
    }
    for (;;) {
      items.push(this.parseValue(depth + 1));
      this.blank();
      const code = this.text.charCodeAt(this.pos);
      this.pos += 1;
      if (code === 0x2c) continue;
      if (code === 0x29) return items;
      throw new StepFormatError("corrupt", "Malformed argument list.");
    }
  }

  parseValue(depth: number): StepArg {
    if (this.budget) {
      this.budget.values -= 1;
      if (this.budget.values < 0) {
        throw new StepFormatError("limits_exceeded", "The file holds more argument values than the reader allows.");
      }
    }
    if (this.pos >= this.end) throw new StepFormatError("corrupt", "Arguments end early.");
    this.blank();
    const text = this.text;
    const code = text.charCodeAt(this.pos);
    if (code === 0x23) {
      let j = this.pos + 1;
      let id = 0;
      while (isDigit(text.charCodeAt(j)) && j - this.pos < 12) {
        id = id * 10 + (text.charCodeAt(j) - 0x30);
        j += 1;
      }
      if (j === this.pos + 1) throw new StepFormatError("corrupt", "Malformed reference.");
      this.pos = j;
      return { k: "ref", id };
    }
    if (code === 0x27) {
      let j = this.pos + 1;
      for (;;) {
        const close = text.indexOf("'", j);
        if (close < 0 || close >= this.end) throw new StepFormatError("corrupt", "A string is not closed.");
        if (text.charCodeAt(close + 1) === 0x27) {
          j = close + 2;
          continue;
        }
        const raw = text.slice(this.pos + 1, close);
        this.pos = close + 1;
        return { k: "str", v: decodeStepString(raw) };
      }
    }
    if (code === 0x28) {
      return { k: "list", items: this.parseList(depth) };
    }
    if (code === 0x24 || code === 0x2a) {
      this.pos += 1;
      return { k: "raw", v: code === 0x24 ? "$" : "*" };
    }
    if (code === 0x2e && !isDigit(text.charCodeAt(this.pos + 1))) {
      const close = text.indexOf(".", this.pos + 1);
      if (close < 0 || close >= this.end) throw new StepFormatError("corrupt", "Malformed enumeration.");
      const v = text.slice(this.pos, close + 1);
      this.pos = close + 1;
      return { k: "raw", v };
    }
    if (isIdentChar(code) && !isDigit(code) && code !== 0x2d) {
      let j = this.pos;
      while (isIdentChar(text.charCodeAt(j))) j += 1;
      const name = text.slice(this.pos, j).toUpperCase();
      this.pos = j;
      this.blank();
      if (text.charCodeAt(this.pos) === 0x28) {
        return { k: "typed", name, args: this.parseList(depth) };
      }
      return { k: "raw", v: name };
    }
    // A number (or anything else up to the next delimiter).
    let j = this.pos;
    while (j < this.end) {
      const c = text.charCodeAt(j);
      if (c === 0x2c || c === 0x29 || isSpace(c)) break;
      j += 1;
    }
    if (j === this.pos) throw new StepFormatError("corrupt", "Unexpected character in arguments.");
    const v = text.slice(this.pos, j);
    this.pos = j;
    return { k: "raw", v };
  }
}

/** Parses one entity's arguments. Complex entities return their parts in `subs`. */
export function parseStepEntity(index: StepIndex, ref: StepEntityRef, budget?: StepParseBudget): StepEntity {
  const { text } = index;
  if (ref.type !== "COMPLEX") {
    const parser = new ArgParser(text, ref.start + ref.type.length, ref.end, budget);
    return { type: ref.type, args: parser.parseList(0) };
  }
  const parser = new ArgParser(text, ref.start + 1, ref.end, budget);
  const subs: Array<{ type: string; args: StepArg[] }> = [];
  for (;;) {
    parser.pos = skipBlank(text, parser.pos);
    if (parser.pos >= ref.end) throw new StepFormatError("corrupt", `Entity #${ref.id} is not closed.`);
    if (text.charCodeAt(parser.pos) === 0x29) break;
    let j = parser.pos;
    while (isIdentChar(text.charCodeAt(j))) j += 1;
    if (j === parser.pos) throw new StepFormatError("corrupt", `Entity #${ref.id} has a malformed part.`);
    const name = text.slice(parser.pos, j).toUpperCase();
    parser.pos = j;
    subs.push({ type: name, args: parser.parseList(0) });
  }
  return { type: "COMPLEX", args: [], subs };
}

/** The argument list of `name` in a simple or complex entity, or undefined when it has no such part. */
export function stepPart(entity: StepEntity, name: string): StepArg[] | undefined {
  if (entity.type === name) return entity.args;
  return entity.subs?.find((sub) => sub.type === name)?.args;
}

export function refId(arg: StepArg | undefined): number | null {
  return arg && arg.k === "ref" ? arg.id : null;
}

export function strValue(arg: StepArg | undefined): string {
  return arg && arg.k === "str" ? arg.v : "";
}


/** Index just past a `/* ... *\/` comment starting at `i`, or `i` when there is none. */
function skipComment(text: string, i: number, end: number): number {
  if (text.charCodeAt(i) === 0x2f && text.charCodeAt(i + 1) === 0x2a) {
    const close = text.indexOf("*/", i + 2);
    return close < 0 || close >= end ? end : close + 2;
  }
  return i;
}

/** The type names of a complex entity's parts, without parsing their arguments. */
export function complexPartNames(index: StepIndex, ref: StepEntityRef): string[] {
  const { text } = index;
  const names: string[] = [];
  let depth = 0;
  let i = ref.start;
  while (i < ref.end) {
    const code = text.charCodeAt(i);
    if (code === 0x27) {
      const close = text.indexOf("'", i + 1);
      if (close < 0 || close >= ref.end) break;
      i = close + 1;
      continue;
    }
    const afterComment = skipComment(text, i, ref.end);
    if (afterComment !== i) {
      i = afterComment;
      continue;
    }
    if (code === 0x28) {
      depth += 1;
      i += 1;
      continue;
    }
    if (code === 0x29) {
      depth -= 1;
      i += 1;
      continue;
    }
    if (depth === 1 && isIdentChar(code) && !isDigit(code)) {
      let j = i;
      while (isIdentChar(text.charCodeAt(j))) j += 1;
      names.push(text.slice(i, j).toUpperCase());
      i = j;
      continue;
    }
    i += 1;
  }
  return names;
}

/** Every `#n` reference in an entity's text, in order, skipping strings and comments. */
export function entityRefs(index: StepIndex, ref: StepEntityRef): number[] {
  const { text } = index;
  const refs: number[] = [];
  let i = ref.start;
  const end = ref.end;
  while (i < end) {
    const code = text.charCodeAt(i);
    if (code === 0x27) {
      let j = i + 1;
      for (;;) {
        const close = text.indexOf("'", j);
        if (close < 0 || close >= end) return refs;
        if (text.charCodeAt(close + 1) === 0x27) {
          j = close + 2;
          continue;
        }
        i = close + 1;
        break;
      }
      continue;
    }
    const afterComment = skipComment(text, i, end);
    if (afterComment !== i) {
      i = afterComment;
      continue;
    }
    if (code === 0x23) {
      let j = i + 1;
      let id = 0;
      while (isDigit(text.charCodeAt(j)) && j - i < 12) {
        id = id * 10 + (text.charCodeAt(j) - 0x30);
        j += 1;
      }
      if (j > i + 1) refs.push(id);
      i = j;
      continue;
    }
    i += 1;
  }
  return refs;
}

const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

/**
 * An entity's text with references renumbered through `renumber`, strings reduced to nothing and real
 * numbers rounded to nine significant digits, so equal geometry written by one exporter hashes equal
 * whatever its entity numbers and labels are.
 */
export function canonicalEntityText(
  index: StepIndex,
  ref: StepEntityRef,
  renumber: (id: number) => number,
): string {
  const { text } = index;
  let out = "";
  let i = ref.start;
  const end = ref.end;
  while (i < end) {
    const code = text.charCodeAt(i);
    if (isSpace(code)) {
      i += 1;
      continue;
    }
    const afterComment = skipComment(text, i, end);
    if (afterComment !== i) {
      i = afterComment;
      continue;
    }
    if (code === 0x27) {
      let j = i + 1;
      for (;;) {
        const close = text.indexOf("'", j);
        if (close < 0 || close >= end) return out;
        if (text.charCodeAt(close + 1) === 0x27) {
          j = close + 2;
          continue;
        }
        i = close + 1;
        break;
      }
      out += "''";
      continue;
    }
    if (code === 0x23) {
      let j = i + 1;
      let id = 0;
      while (isDigit(text.charCodeAt(j)) && j - i < 12) {
        id = id * 10 + (text.charCodeAt(j) - 0x30);
        j += 1;
      }
      out += `#${renumber(id)}`;
      i = j;
      continue;
    }
    if (isIdentChar(code) && !isDigit(code) && code !== 0x2d) {
      let j = i;
      while (isIdentChar(text.charCodeAt(j))) j += 1;
      out += text.slice(i, j).toUpperCase();
      i = j;
      continue;
    }
    if (code === 0x2e && !isDigit(text.charCodeAt(i + 1))) {
      const close = text.indexOf(".", i + 1);
      const stop = close < 0 || close >= end ? end : close + 1;
      out += text.slice(i, stop).toUpperCase();
      i = stop;
      continue;
    }
    if (isDigit(code) || code === 0x2d || code === 0x2b || code === 0x2e) {
      NUMBER.lastIndex = i;
      const match = NUMBER.exec(text);
      if (match && match.index === i && i + match[0].length <= end) {
        const value = Number(match[0]);
        out += Number.isFinite(value) ? (Math.abs(value) < 1e-12 ? "0" : value.toPrecision(9)) : match[0];
        i += match[0].length;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  return out;
}

/** The entity's text with every reference renumbered, everything else untouched (for writing a new file). */
export function remapEntityText(index: StepIndex, ref: StepEntityRef, renumber: (id: number) => number): string {
  const { text } = index;
  let out = "";
  let last = ref.start;
  let i = ref.start;
  const end = ref.end;
  while (i < end) {
    const code = text.charCodeAt(i);
    if (code === 0x27) {
      let j = i + 1;
      for (;;) {
        const close = text.indexOf("'", j);
        if (close < 0 || close >= end) return out + text.slice(last, end);
        if (text.charCodeAt(close + 1) === 0x27) {
          j = close + 2;
          continue;
        }
        i = close + 1;
        break;
      }
      continue;
    }
    const afterComment = skipComment(text, i, end);
    if (afterComment !== i) {
      i = afterComment;
      continue;
    }
    if (code === 0x23) {
      let j = i + 1;
      let id = 0;
      while (isDigit(text.charCodeAt(j)) && j - i < 12) {
        id = id * 10 + (text.charCodeAt(j) - 0x30);
        j += 1;
      }
      if (j > i + 1) {
        out += text.slice(last, i) + `#${renumber(id)}`;
        last = j;
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return out + text.slice(last, end);
}
