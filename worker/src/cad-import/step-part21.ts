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
  /** `cut` is set when the decoded text was longer than the reader keeps; `v` then holds only its start. */
  | { k: "str"; v: string; cut?: true }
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
/** Parts of one complex entity; real files use a handful (AP214 complex entities have fewer than 20). */
export const MAX_COMPLEX_PARTS = 64;
const MAX_STRING_CHARS = 1024;

const isSpace = (code: number) => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
const isDigit = (code: number) => code >= 0x30 && code <= 0x39;
const isIdentChar = (code: number) =>
  (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || isDigit(code) || code === 0x5f || code === 0x2d;

const enum Tok {
  End,
  Keyword,
  Instance,
  Str,
  Open,
  Close,
  Comma,
  Semi,
  Equals,
  Other,
}

/**
 * An ISO 10303-21 lexer. Comments, strings (with doubled quotes), binary literals and instance names are
 * whole tokens, so section and entity boundaries are only ever found between tokens. It allocates nothing
 * per token: the current token is described by `kind`, `start` and `end`.
 */
class Lexer {
  kind: Tok = Tok.End;
  start = 0;
  end = 0;
  constructor(
    private readonly text: string,
    public pos: number,
  ) {}

  next(): Tok {
    const text = this.text;
    const n = text.length;
    let i = this.pos;
    for (;;) {
      while (i < n && isSpace(text.charCodeAt(i))) i += 1;
      if (text.charCodeAt(i) === 0x2f && text.charCodeAt(i + 1) === 0x2a) {
        const close = text.indexOf("*/", i + 2);
        if (close < 0) throw new StepFormatError("corrupt", "A comment is not closed.");
        i = close + 2;
        continue;
      }
      break;
    }
    this.start = i;
    if (i >= n) {
      this.end = i;
      this.pos = i;
      return (this.kind = Tok.End);
    }
    const code = text.charCodeAt(i);
    let kind: Tok;
    let j = i + 1;
    if (code === 0x27 /* ' */) {
      for (;;) {
        const close = text.indexOf("'", j);
        if (close < 0) throw new StepFormatError("corrupt", "A string is not closed.");
        if (text.charCodeAt(close + 1) === 0x27) {
          j = close + 2;
          continue;
        }
        j = close + 1;
        break;
      }
      kind = Tok.Str;
    } else if (code === 0x22 /* " */) {
      const close = text.indexOf('"', j);
      if (close < 0) throw new StepFormatError("corrupt", "A binary value is not closed.");
      j = close + 1;
      kind = Tok.Other;
    } else if (code === 0x3c /* < */) {
      // Edition-3 resource identifiers (<uri>) in ANCHOR and REFERENCE sections are one token, so a "/*",
      // quote or ";" inside them is never read as a comment, string or terminator.
      const close = text.indexOf(">", j);
      if (close < 0) throw new StepFormatError("corrupt", "A resource identifier is not closed.");
      j = close + 1;
      kind = Tok.Other;
    } else if (code === 0x21 /* ! */ && isIdentChar(text.charCodeAt(j)) && !isDigit(text.charCodeAt(j)) && text.charCodeAt(j) !== 0x2d) {
      // A user-defined keyword (!NAME) is one keyword, so a header record such as !EXPORTNOTE('x'); reads like
      // any other and is skipped.
      while (isIdentChar(text.charCodeAt(j))) j += 1;
      kind = Tok.Keyword;
    } else if (code === 0x23 /* # */ && isDigit(text.charCodeAt(j))) {
      while (isDigit(text.charCodeAt(j))) j += 1;
      kind = Tok.Instance;
    } else if (isIdentChar(code) && !isDigit(code) && code !== 0x2d) {
      while (isIdentChar(text.charCodeAt(j))) j += 1;
      kind = Tok.Keyword;
    } else if (code === 0x28) kind = Tok.Open;
    else if (code === 0x29) kind = Tok.Close;
    else if (code === 0x2c) kind = Tok.Comma;
    else if (code === 0x3b) kind = Tok.Semi;
    else if (code === 0x3d) kind = Tok.Equals;
    else {
      // Numbers, enumerations, $, *, user-defined keywords: everything up to the next delimiter.
      while (j < n && !isDelimiter(text.charCodeAt(j)) && !(text.charCodeAt(j) === 0x2f && text.charCodeAt(j + 1) === 0x2a)) j += 1;
      kind = Tok.Other;
    }
    this.end = j;
    this.pos = j;
    return (this.kind = kind);
  }

  word(): string {
    return this.text.slice(this.start, this.end).toUpperCase();
  }

  isWord(word: string): boolean {
    return this.kind === Tok.Keyword && this.end - this.start === word.length && this.word() === word;
  }

  expect(kind: Tok, what: string): void {
    if (this.next() !== kind) throw new StepFormatError("corrupt", `Expected ${what} at ${this.start}.`);
  }

  /** Consumes a balanced parenthesised group whose "(" was just read. */
  skipGroup(): void {
    let depth = 1;
    while (depth > 0) {
      const kind = this.next();
      if (kind === Tok.End) throw new StepFormatError("corrupt", "A parenthesis is not closed.");
      if (kind === Tok.Open) depth += 1;
      else if (kind === Tok.Close) depth -= 1;
    }
  }
}

const isDelimiter = (code: number) =>
  isSpace(code) || code === 0x3c || code === 0x28 || code === 0x29 || code === 0x2c || code === 0x3b || code === 0x3d || code === 0x27 || code === 0x22 || code === 0x23;

/** Sections other than DATA that may follow the header (edition 3); they carry no geometry and are skipped. */
const SKIPPED_SECTIONS = new Set(["ANCHOR", "REFERENCE"]);

/**
 * Indexes a Part 21 file. Everything is read from tokens: the HEADER, then at most one ANCHOR and at most one
 * REFERENCE section in that order (edition 3), then exactly one DATA section (plain `DATA;` or the edition-3
 * `DATA(...);`) and the closing `END-ISO-10303-21;`. A second DATA section is refused, never skipped, and so
 * is an ANCHOR or REFERENCE section out of that order.
 */
export function indexStep(text: string, limits: StepScanLimits): StepIndex {
  if (text.length > limits.maxChars) {
    throw new StepFormatError("limits_exceeded", "The file is larger than the reader allows.");
  }
  const lex = new Lexer(text, text.charCodeAt(0) === 0xfeff ? 1 : 0);
  if (lex.next() !== Tok.Keyword || !lex.isWord("ISO-10303-21")) {
    throw new StepFormatError("not_step", "The file does not start with ISO-10303-21;.");
  }
  lex.expect(Tok.Semi, '";" after ISO-10303-21');
  lex.next();
  if (!lex.isWord("HEADER")) throw new StepFormatError("corrupt", "There is no HEADER section.");
  lex.expect(Tok.Semi, '";" after HEADER');

  // HEADER: entities until ENDSEC; the schema is the first string of FILE_SCHEMA.
  let schema: string | null = null;
  for (;;) {
    const kind = lex.next();
    if (kind === Tok.End) throw new StepFormatError("corrupt", "The HEADER section is not closed.");
    if (kind !== Tok.Keyword) throw new StepFormatError("corrupt", `Unexpected text in the HEADER section at ${lex.start}.`);
    if (lex.isWord("ENDSEC")) {
      lex.expect(Tok.Semi, '";" after ENDSEC');
      break;
    }
    const isSchema = lex.isWord("FILE_SCHEMA");
    lex.expect(Tok.Open, "an argument list in the HEADER");
    let depth = 1;
    while (depth > 0) {
      const inner = lex.next();
      if (inner === Tok.End) throw new StepFormatError("corrupt", "The HEADER section is not closed.");
      if (inner === Tok.Open) depth += 1;
      else if (inner === Tok.Close) depth -= 1;
      else if (inner === Tok.Str && isSchema) {
        // Several schemas would let a named DATA section be governed by one this reader never checks.
        if (schema !== null) throw new StepFormatError("unsupported_encoding", "The file declares more than one schema, which this reader does not read.");
        schema = text.slice(lex.start + 1, lex.end - 1).replace(/''/g, "'");
      }
    }
    lex.expect(Tok.Semi, '";" after a HEADER entity');
  }

  const entities = new Map<number, StepEntityRef>();
  const order: number[] = [];
  let sawData = false;
  const seenSections = new Set<string>();
  for (;;) {
    const kind = lex.next();
    if (kind === Tok.End) throw new StepFormatError("corrupt", "The file does not end with END-ISO-10303-21;.");
    if (kind !== Tok.Keyword) throw new StepFormatError("corrupt", `Unexpected text between sections at ${lex.start}.`);
    const word = lex.word();
    if (word === "END-ISO-10303-21") {
      lex.expect(Tok.Semi, '";" after END-ISO-10303-21');
      if (lex.next() !== Tok.End) {
        throw new StepFormatError("unsupported_encoding", "The file holds more after END-ISO-10303-21; (a second exchange structure), which this reader does not read.");
      }
      break;
    }
    if (word === "DATA") {
      if (sawData) {
        throw new StepFormatError("unsupported_encoding", "The file has more than one DATA section, which this reader does not read.");
      }
      sawData = true;
      const after = lex.next();
      if (after === Tok.Open) {
        lex.skipGroup();
        lex.expect(Tok.Semi, '";" after DATA(...)');
      } else if (after !== Tok.Semi) {
        throw new StepFormatError("corrupt", 'Expected ";" after DATA.');
      }
      readDataSection(lex, text, limits, entities, order);
      continue;
    }
    if (SKIPPED_SECTIONS.has(word)) {
      // Part 21 edition 3: ANCHOR, then REFERENCE, each at most once, both before DATA.
      if (sawData || seenSections.has(word) || (word === "ANCHOR" && seenSections.has("REFERENCE"))) {
        throw new StepFormatError("corrupt", `The ${word} section is out of order or repeated.`);
      }
      seenSections.add(word);
      lex.expect(Tok.Semi, `";" after ${word}`);
      for (;;) {
        const inner = lex.next();
        if (inner === Tok.End) throw new StepFormatError("corrupt", `The ${word} section is not closed.`);
        if (inner === Tok.Keyword && lex.isWord("ENDSEC")) break;
      }
      lex.expect(Tok.Semi, '";" after ENDSEC');
      continue;
    }
    throw new StepFormatError("unsupported_encoding", `The file has a ${word} section, which this reader does not read.`);
  }
  if (!sawData) throw new StepFormatError("corrupt", "There is no DATA section.");
  return { text, schema, entities, order };
}

function readDataSection(lex: Lexer, text: string, limits: StepScanLimits, entities: Map<number, StepEntityRef>, order: number[]): void {
  for (;;) {
    const kind = lex.next();
    if (kind === Tok.End) throw new StepFormatError("corrupt", "The DATA section is not closed.");
    if (kind === Tok.Keyword && lex.isWord("ENDSEC")) {
      lex.expect(Tok.Semi, '";" after ENDSEC');
      return;
    }
    if (kind !== Tok.Instance) {
      if (kind === Tok.Other && text.charCodeAt(lex.start) === 0x23) throw new StepFormatError("corrupt", "An entity has no number.");
      throw new StepFormatError("corrupt", `Unexpected text in the DATA section at ${lex.start}.`);
    }
    if (lex.end - lex.start > 13) throw new StepFormatError("corrupt", "An entity number is too long.");
    const id = Number(text.slice(lex.start + 1, lex.end));
    if (lex.next() !== Tok.Equals) throw new StepFormatError("corrupt", `Entity #${id} has no "=".`);
    const first = lex.next();
    const start = lex.start;
    let type: string;
    if (first === Tok.Open) {
      type = "COMPLEX";
      lex.skipGroup();
    } else if (first === Tok.Keyword) {
      type = lex.word();
      lex.expect(Tok.Open, `the arguments of entity #${id}`);
      lex.skipGroup();
    } else {
      throw new StepFormatError("corrupt", `Entity #${id} has no type.`);
    }
    if (lex.next() !== Tok.Semi) throw new StepFormatError("corrupt", `Entity #${id} is not ended by ";".`);
    const end = lex.start;
    if (entities.has(id)) {
      throw new StepFormatError("corrupt", `Entity #${id} is defined twice.`);
    }
    if (entities.size >= limits.maxEntities) {
      throw new StepFormatError("limits_exceeded", "The file holds more entities than the reader allows.");
    }
    entities.set(id, { id, type, start, end });
    order.push(id);
  }
}

/** Decodes the `\X2\...\X0\`, `\X4\...\X0\`, `\X\hh`, `\S\c` and `\\\\` escapes and removes control characters. */
export function decodeStepString(raw: string): string {
  return decodeStepStringWithCut(raw).v;
}

/** As decodeStepString, and whether the text was cut at the reader's string length. */
function decodeStepStringWithCut(raw: string): { v: string; cut: boolean } {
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
  let i = 0;
  for (; i < out.length && cleaned.length < MAX_STRING_CHARS; i += 1) {
    const code = out.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += out[i];
  }
  // Anything left after the cap other than control characters and spaces means the text was cut.
  let cut = false;
  for (; i < out.length && !cut; i += 1) {
    const code = out.charCodeAt(i);
    cut = code > 0x20 && code !== 0x7f;
  }
  return { v: cleaned.trim(), cut };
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

/** Recursive-descent reader of an entity's arguments, over the same tokens the index was built from. */
class ArgParser {
  private readonly lex: Lexer;
  constructor(
    private readonly text: string,
    start: number,
    private readonly end: number,
    private readonly budget?: StepParseBudget,
  ) {
    this.lex = new Lexer(text, start);
    this.advance();
  }

  peek(): Tok {
    return this.lex.kind;
  }

  advance(): Tok {
    const kind = this.lex.next();
    if (kind !== Tok.End && this.lex.start >= this.end) return (this.lex.kind = Tok.End);
    return kind;
  }

  word(): string {
    return this.lex.word();
  }

  /** Every list, value and complex-entity part costs one unit of the shared budget. */
  charge(): void {
    if (this.budget) {
      this.budget.values -= 1;
      if (this.budget.values < 0) {
        throw new StepFormatError("limits_exceeded", "The file holds more argument values than the reader allows.");
      }
    }
  }

  parseList(depth: number): StepArg[] {
    if (depth > MAX_ARG_DEPTH) throw new StepFormatError("corrupt", "Arguments are nested too deeply.");
    this.charge();
    if (this.peek() !== Tok.Open) throw new StepFormatError("corrupt", "Expected an argument list.");
    this.advance();
    const items: StepArg[] = [];
    if (this.peek() === Tok.Close) {
      this.advance();
      return items;
    }
    for (;;) {
      items.push(this.parseValue(depth + 1));
      const kind = this.peek();
      if (kind === Tok.Comma) {
        this.advance();
        continue;
      }
      if (kind === Tok.Close) {
        this.advance();
        return items;
      }
      throw new StepFormatError("corrupt", "Malformed argument list.");
    }
  }

  parseValue(depth: number): StepArg {
    this.charge();
    const { lex, text } = this;
    switch (lex.kind) {
      case Tok.Instance: {
        if (lex.end - lex.start > 13) throw new StepFormatError("corrupt", "Malformed reference.");
        const id = Number(text.slice(lex.start + 1, lex.end));
        this.advance();
        return { k: "ref", id };
      }
      case Tok.Str: {
        const raw = text.slice(lex.start + 1, lex.end - 1);
        this.advance();
        const { v, cut } = decodeStepStringWithCut(raw);
        return cut ? { k: "str", v, cut: true } : { k: "str", v };
      }
      case Tok.Open:
        return { k: "list", items: this.parseList(depth) };
      case Tok.Keyword: {
        const name = lex.word();
        this.advance();
        if (this.peek() === Tok.Open) return { k: "typed", name, args: this.parseList(depth) };
        return { k: "raw", v: name };
      }
      case Tok.Other: {
        // Numbers, enumerations, $ and *.
        const v = text.slice(lex.start, lex.end);
        this.advance();
        return { k: "raw", v };
      }
      case Tok.End:
        throw new StepFormatError("corrupt", "Arguments end early.");
      default:
        throw new StepFormatError("corrupt", "Unexpected character in arguments.");
    }
  }
}

/** Parses one entity's arguments. Complex entities return their parts in `subs`. */
export function parseStepEntity(index: StepIndex, ref: StepEntityRef, budget?: StepParseBudget): StepEntity {
  const parser = new ArgParser(index.text, ref.start, ref.end, budget);
  if (ref.type !== "COMPLEX") {
    if (parser.peek() !== Tok.Keyword) throw new StepFormatError("corrupt", `Entity #${ref.id} has no type.`);
    parser.advance();
    return { type: ref.type, args: parser.parseList(0) };
  }
  if (parser.peek() !== Tok.Open) throw new StepFormatError("corrupt", `Entity #${ref.id} is not a complex entity.`);
  parser.advance();
  const subs: Array<{ type: string; args: StepArg[] }> = [];
  for (;;) {
    const kind = parser.peek();
    if (kind === Tok.Close) break;
    if (kind === Tok.End) throw new StepFormatError("corrupt", `Entity #${ref.id} is not closed.`);
    if (kind !== Tok.Keyword) throw new StepFormatError("corrupt", `Entity #${ref.id} has a malformed part.`);
    if (subs.length >= MAX_COMPLEX_PARTS) {
      throw new StepFormatError("limits_exceeded", `Entity #${ref.id} has more complex-entity parts than the reader allows.`);
    }
    parser.charge();
    const name = parser.word();
    parser.advance();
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

/** Whether a string argument was cut at the reader's string length, so its text is not the whole value. */
export function isCutString(arg: StepArg | undefined): boolean {
  return arg !== undefined && arg.k === "str" && arg.cut === true;
}


/** Walks the tokens of one indexed entity (its text is already known to be balanced and closed). */
function entityTokens(index: StepIndex, ref: StepEntityRef, visit: (lex: Lexer, kind: Tok) => void): void {
  const lex = new Lexer(index.text, ref.start);
  for (;;) {
    const kind = lex.next();
    if (kind === Tok.End || lex.start >= ref.end) return;
    visit(lex, kind);
  }
}

const instanceId = (text: string, lex: Lexer) => Number(text.slice(lex.start + 1, lex.end));

/** The type names of a complex entity's parts, without parsing their arguments. */
export function complexPartNames(index: StepIndex, ref: StepEntityRef): string[] {
  const names: string[] = [];
  let depth = 0;
  entityTokens(index, ref, (lex, kind) => {
    if (kind === Tok.Open) depth += 1;
    else if (kind === Tok.Close) depth -= 1;
    else if (kind === Tok.Keyword && depth === 1) {
      if (names.length >= MAX_COMPLEX_PARTS) {
        throw new StepFormatError("limits_exceeded", `Entity #${ref.id} has more complex-entity parts than the reader allows.`);
      }
      names.push(lex.word());
    }
  });
  return names;
}

/** Every `#n` reference in an entity's text, in order (strings and comments are never read as references). */
/**
 * Calls `visit` for each reference in an entity, in order, without collecting them first: an entity can
 * repeat one reference millions of times, so callers charge and deduplicate as they go.
 */
export function forEachEntityRef(index: StepIndex, ref: StepEntityRef, visit: (target: number) => void): void {
  entityTokens(index, ref, (lex, kind) => {
    if (kind === Tok.Instance) visit(instanceId(index.text, lex));
  });
}

/**
 * Whether the entity uses an edition-3 value instance (`@name`). Those are defined in the REFERENCE section,
 * which this reader skips, so an entity that uses one cannot be copied into a standalone file.
 */
export function usesValueInstance(index: StepIndex, ref: StepEntityRef): boolean {
  let found = false;
  entityTokens(index, ref, (lex, kind) => {
    if (kind === Tok.Other && index.text.charCodeAt(lex.start) === 0x40) found = true;
  });
  return found;
}

export function entityRefs(index: StepIndex, ref: StepEntityRef): number[] {
  const refs: number[] = [];
  entityTokens(index, ref, (lex, kind) => {
    if (kind === Tok.Instance) refs.push(instanceId(index.text, lex));
  });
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
  entityTokens(index, ref, (lex, kind) => {
    switch (kind) {
      case Tok.Str:
        out += "''";
        return;
      case Tok.Instance:
        out += `#${renumber(instanceId(text, lex))}`;
        return;
      case Tok.Keyword:
        out += lex.word();
        return;
      case Tok.Other: {
        const token = text.slice(lex.start, lex.end);
        const code = token.charCodeAt(0);
        if (code === 0x2e && !isDigit(token.charCodeAt(1))) {
          out += token.toUpperCase();
          return;
        }
        if (isDigit(code) || code === 0x2d || code === 0x2b || code === 0x2e) {
          NUMBER.lastIndex = 0;
          const match = NUMBER.exec(token);
          if (match && match[0].length === token.length) {
            const value = Number(token);
            out += Number.isFinite(value) ? (Math.abs(value) < 1e-12 ? "0" : value.toPrecision(9)) : token;
            return;
          }
        }
        out += token;
        return;
      }
      default:
        out += text[lex.start];
    }
  });
  return out;
}

/** The entity's text with every reference renumbered, everything else untouched (for writing a new file). */
export function remapEntityText(index: StepIndex, ref: StepEntityRef, renumber: (id: number) => number): string {
  const { text } = index;
  let out = "";
  let last = ref.start;
  entityTokens(index, ref, (lex, kind) => {
    if (kind !== Tok.Instance) return;
    out += text.slice(last, lex.start) + `#${renumber(instanceId(text, lex))}`;
    last = lex.end;
  });
  return out + text.slice(last, ref.end);
}
