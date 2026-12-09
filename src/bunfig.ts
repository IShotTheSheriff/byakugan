/**
 * The `preload` lists of a Bun `bunfig.toml`: top-level `preload` (every `bun run`) and
 * `[test] preload` (every `bun test`). A small TOML reader for those keys only, since the file comes
 * from a pull request: anything it does not understand is an error, never an empty list.
 */

/** Bigger files are refused rather than scanned. A real bunfig is a few hundred bytes. */
const MAX_SIZE = 1_000_000;
const MAX_DEPTH = 32;

class TomlError extends Error {}

type Value = string | Value[] | { [key: string]: Value } | null;

/**
 * `preload`: every string under a key named `preload`, at any table, dotted key or inline table,
 * which `bun test` may load. `run`: the ones outside `[test]`, plus `[serve.static] plugins`,
 * which `bun run` loads. Collecting from tables Bun ignores only adds entries, so it can only
 * over-approximate.
 */
export const bunPreloads = (text: string): { preload: string[]; run: string[] } | { error: string } => {
  if (text.length > MAX_SIZE) return { error: `larger than ${MAX_SIZE} bytes` };
  try {
    const preload: string[] = [];
    const run: string[] = [];
    new Reader(text, (path, value) => {
      const last = path[path.length - 1];
      const plugins = last === 'plugins' && path.length === 3 && path[0] === 'serve' && path[1] === 'static';
      if (last !== 'preload' && !plugins) return;
      let strings: string[];
      if (typeof value === 'string') strings = [value];
      else if (Array.isArray(value) && value.every(v => typeof v === 'string')) strings = value as string[];
      else throw new TomlError(`${path.join('.')} is not a string or a list of strings`);
      if (!plugins) preload.push(...strings);
      if (plugins || path[0] !== 'test') run.push(...strings);
    }).document();
    return { preload, run };
  } catch (error) {
    if (error instanceof TomlError) return { error: error.message };
    throw error;
  }
};

const BARE_KEY = /[A-Za-z0-9_-]/;
const SCALAR = /[A-Za-z0-9_+\-.:]/;

class Reader {
  private pos = 0;
  private line = 1;
  private text: string;
  private onPair: (path: string[], value: Value) => void;

  constructor(text: string, onPair: (path: string[], value: Value) => void) {
    this.text = text;
    this.onPair = onPair;
  }

  private fail(message: string): never {
    throw new TomlError(`line ${this.line}: ${message}`);
  }

  private peek(offset = 0) {
    return this.text[this.pos + offset];
  }

  private startsWith(s: string) {
    return this.text.startsWith(s, this.pos);
  }

  private advance(n = 1) {
    for (let i = 0; i < n; i++) if (this.text[this.pos++] === '\n') this.line++;
  }

  /** Spaces and tabs on the current line. */
  private blank() {
    while (this.peek() === ' ' || this.peek() === '\t') this.advance();
  }

  private comment() {
    if (this.peek() !== '#') return;
    while (this.pos < this.text.length && this.peek() !== '\n') this.advance();
  }

  /** The end of a line: a comment, then a newline or the end of the file. */
  private endOfLine() {
    this.blank();
    this.comment();
    if (this.pos >= this.text.length) return;
    if (this.startsWith('\r\n')) this.advance(2);
    else if (this.peek() === '\n') this.advance();
    else this.fail(`unexpected ${JSON.stringify(this.peek())}`);
  }

  /** Whitespace, newlines and comments, inside an array. */
  private gap() {
    for (;;) {
      const c = this.peek();
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') this.advance();
      else if (c === '#') this.comment();
      else return;
    }
  }

  document() {
    let table: string[] = [];
    while (this.pos < this.text.length) {
      this.blank();
      const c = this.peek();
      if (c === undefined) break;
      if (c === '#' || c === '\n' || c === '\r') {
        this.endOfLine();
        continue;
      }
      if (c === '[') {
        const array = this.startsWith('[[');
        this.advance(array ? 2 : 1);
        this.blank();
        table = this.key();
        this.blank();
        if (!this.startsWith(array ? ']]' : ']')) this.fail('unclosed table header');
        this.advance(array ? 2 : 1);
        this.endOfLine();
        continue;
      }
      this.pair(table, 0);
      this.endOfLine();
    }
  }

  /** `key = value`, reported with its full path. */
  private pair(table: string[], depth: number) {
    const key = this.key();
    this.blank();
    if (this.peek() !== '=') this.fail('expected =');
    this.advance();
    this.blank();
    const path = [...table, ...key];
    this.onPair(path, this.value(path, depth));
  }

  /** A bare, quoted or dotted key, as its segments. */
  private key(): string[] {
    const parts: string[] = [];
    for (;;) {
      this.blank();
      const c = this.peek();
      if (c === '"' && !this.startsWith('"""')) parts.push(this.basic());
      else if (c === "'" && !this.startsWith("'''")) parts.push(this.literal());
      else {
        const start = this.pos;
        while (this.pos < this.text.length && BARE_KEY.test(this.peek())) this.advance();
        if (this.pos === start) this.fail('expected a key');
        parts.push(this.text.slice(start, this.pos));
      }
      this.blank();
      if (this.peek() !== '.') return parts;
      this.advance();
    }
  }

  private value(path: string[], depth: number): Value {
    if (depth > MAX_DEPTH) this.fail('nested too deep');
    if (this.startsWith('"""')) return this.multiline('"""');
    if (this.startsWith("'''")) return this.multiline("'''");
    const c = this.peek();
    if (c === '"') return this.basic();
    if (c === "'") return this.literal();
    if (c === '[') {
      this.advance();
      const out: Value[] = [];
      for (;;) {
        this.gap();
        if (this.peek() === ']') break;
        out.push(this.value(path, depth + 1));
        this.gap();
        if (this.peek() === ',') this.advance();
        else if (this.peek() !== ']') this.fail('expected , or ] in a list');
      }
      this.advance();
      return out;
    }
    if (c === '{') {
      this.advance();
      const out: { [key: string]: Value } = {};
      this.blank();
      if (this.peek() === '}') {
        this.advance();
        return out;
      }
      for (;;) {
        this.blank();
        this.pair(path, depth + 1);
        this.blank();
        if (this.peek() === ',') this.advance();
        else if (this.peek() === '}') {
          this.advance();
          return out;
        } else this.fail('expected , or } in an inline table');
      }
    }
    // A number, boolean or date: not a path, so its value does not matter. A date may hold one space.
    const start = this.pos;
    while (this.pos < this.text.length && (SCALAR.test(this.peek()) || (this.peek() === ' ' && this.pos > start && /\d/.test(this.peek(-1)) && /\d/.test(this.peek(1) ?? '')))) this.advance();
    if (this.pos === start) this.fail('expected a value');
    return null;
  }

  private basic(): string {
    this.advance();
    let out = '';
    for (;;) {
      const c = this.peek();
      if (c === undefined || c === '\n') this.fail('unclosed string');
      this.advance();
      if (c === '"') return out;
      out += c === '\\' ? this.escape() : c;
    }
  }

  private escape(): string {
    const c = this.peek();
    this.advance();
    const simple: Record<string, string> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' };
    if (c !== undefined && c in simple) return simple[c];
    const digits = c === 'u' ? 4 : c === 'U' ? 8 : c === 'x' ? 2 : 0;
    const hex = this.text.slice(this.pos, this.pos + digits);
    if (digits === 0 || !new RegExp(`^[0-9a-fA-F]{${digits}}$`).test(hex)) this.fail('unknown escape');
    this.advance(digits);
    const code = parseInt(hex, 16);
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) this.fail('bad escape');
    return String.fromCodePoint(code);
  }

  private literal(): string {
    this.advance();
    const end = this.text.indexOf("'", this.pos);
    const newline = this.text.indexOf('\n', this.pos);
    if (end === -1 || (newline !== -1 && newline < end)) this.fail('unclosed string');
    const out = this.text.slice(this.pos, end);
    this.advance(end + 1 - this.pos);
    return out;
  }

  private multiline(quote: '"""' | "'''"): string {
    this.advance(3);
    if (this.startsWith('\r\n')) this.advance(2);
    else if (this.peek() === '\n') this.advance();
    let out = '';
    for (;;) {
      if (this.pos >= this.text.length) this.fail('unclosed string');
      if (this.startsWith(quote)) {
        // Up to two quotes may sit right before the closing three.
        let extra = 0;
        while (extra < 2 && this.peek(3 + extra) === quote[0]) extra++;
        out += quote[0].repeat(extra);
        this.advance(3 + extra);
        return out;
      }
      const c = this.peek();
      this.advance();
      if (c === '\\' && quote === '"""') {
        // A backslash at the end of a line trims the newline and the whitespace after it.
        let ahead = this.pos;
        while (this.text[ahead] === ' ' || this.text[ahead] === '\t') ahead++;
        if (this.text[ahead] === '\n' || this.text.startsWith('\r\n', ahead)) {
          this.advance(ahead - this.pos);
          while (/[ \t\r\n]/.test(this.peek() ?? '')) this.advance();
        } else out += this.escape();
      } else out += c;
    }
  }
}
