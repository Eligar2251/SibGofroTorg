// =========================================================
// FILE: src/lib/eps-die/ps-core.ts
// PostScript: объекты языка, разбор текста программы и фильтры данных.
// Выполнение — в ps-vm.ts, команды — в ps-operators.ts.
// =========================================================

/** Файл не читается: текст ошибки показываем человеку. */
export class EpsReadError extends Error {}

/** Ошибка самой программы: её может перехватить команда stopped. */
export class PsError extends Error {
  readonly errorName: string;
  readonly command: string;
  constructor(errorName: string, command = "") {
    super(command ? `${errorName}: ${command}` : errorName);
    this.errorName = errorName;
    this.command = command;
  }
}

// ─── Объекты языка ─────────────────────────────────────────

export class PsName {
  readonly name: string;
  readonly exec: boolean;
  constructor(name: string, exec: boolean) {
    this.name = name;
    this.exec = exec;
  }
}

/** Строка — окно в общий буфер: части строки делят одни и те же байты. */
export class PsString {
  readonly bytes: Uint8Array;
  readonly offset: number;
  readonly length: number;
  readonly exec: boolean;
  constructor(bytes: Uint8Array, offset = 0, length = bytes.length, exec = false) {
    this.bytes = bytes;
    this.offset = offset;
    this.length = length;
    this.exec = exec;
  }
  view(): Uint8Array {
    return this.bytes.subarray(this.offset, this.offset + this.length);
  }
  text(): string {
    return latin1(this.view());
  }
}

/** Массив или процедура (exec). Части массива тоже делят содержимое. */
export class PsArray {
  readonly items: PsObject[];
  readonly offset: number;
  readonly length: number;
  readonly exec: boolean;
  constructor(items: PsObject[], offset = 0, length = items.length, exec = false) {
    this.items = items;
    this.offset = offset;
    this.length = length;
    this.exec = exec;
  }
  list(): PsObject[] {
    return this.items.slice(this.offset, this.offset + this.length);
  }
}

export class PsDict {
  readonly map = new Map<unknown, PsObject>();
  readonly max: number;
  constructor(max = 0) {
    this.max = max;
  }
}

export class PsMark {}

export class PsSave {
  readonly depth: number;
  constructor(depth: number) {
    this.depth = depth;
  }
}

/** Поток: сам файл, строка или результат фильтра. Фильтр срабатывает при
 *  первом чтении: данные часто идут уже после его создания. */
export class PsFile {
  readonly exec: boolean;
  private opened: Source | null = null;
  private readonly open: () => Source;
  constructor(open: () => Source, exec = false) {
    this.open = open;
    this.exec = exec;
  }
  get source(): Source {
    this.opened ??= this.open();
    return this.opened;
  }
  as(exec: boolean): PsFile {
    return new PsFile(() => this.source, exec);
  }
}

export type PsObject =
  | number
  | boolean
  | null
  | PsName
  | PsString
  | PsArray
  | PsDict
  | PsMark
  | PsSave
  | PsFile
  | PsOperator;

export class PsOperator {
  readonly name: string;
  readonly run: (vm: never) => void;
  constructor(name: string, run: (vm: never) => void) {
    this.name = name;
    this.run = run;
  }
}

const execNames = new Map<string, PsName>();
const literalNames = new Map<string, PsName>();

export function nameOf(name: string, exec = false): PsName {
  const pool = exec ? execNames : literalNames;
  let found = pool.get(name);
  if (!found) {
    found = new PsName(name, exec);
    if (pool.size < 50_000) pool.set(name, found);
  }
  return found;
}

export function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return out;
}

export function toBytes(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0) & 255);
}

export function str(text: string): PsString {
  return new PsString(toBytes(text));
}

export function arr(items: PsObject[], exec = false): PsArray {
  return new PsArray(items, 0, items.length, exec);
}

export function dictOf(entries: Record<string, PsObject>): PsDict {
  const dict = new PsDict();
  for (const [key, value] of Object.entries(entries)) dict.map.set(key, value);
  return dict;
}

/** Ключ словаря: имя и строка с одним текстом — один и тот же ключ. */
export function keyOf(value: PsObject): unknown {
  if (value instanceof PsName) return value.name;
  if (value instanceof PsString) return value.text();
  return value;
}

export function withExec(v: PsObject, exec: boolean): PsObject {
  if (v instanceof PsName) return nameOf(v.name, exec);
  if (v instanceof PsArray) return new PsArray(v.items, v.offset, v.length, exec);
  if (v instanceof PsString) return new PsString(v.bytes, v.offset, v.length, exec);
  if (v instanceof PsFile) return v.as(exec);
  return v;
}

// ─── Разбор текста программы ───────────────────────────────

export const EOF = Symbol("eof");
const CLOSE = Symbol("}");

type Lookup = (name: string) => PsObject;

function isSpace(c: number): boolean {
  return c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
}

const DELIMITERS = new Set(toBytes("()<>[]{}/%"));

export function hexValue(c: number): number {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 65 && c <= 70) return c - 55;
  if (c >= 97 && c <= 102) return c - 87;
  return -1;
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const RADIX = /^(\d{1,2})#([0-9a-zA-Z]+)$/;
const ESCAPES: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };

/** Байты программы и место, до которого дочитали. */
export class Source {
  readonly bytes: Uint8Array;
  readonly end: number;
  pos: number;
  constructor(bytes: Uint8Array, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
  }

  read(): number {
    return this.pos < this.end ? this.bytes[this.pos++] : -1;
  }

  /** Следующий объект программы. `lookup` нужен для //имён. */
  token(lookup: Lookup): PsObject | typeof EOF {
    for (;;) {
      const token = this.next(lookup);
      // Лишняя закрывающая скобка вне процедуры — мусор, пропускаем.
      if (token !== CLOSE) return token;
    }
  }

  private next(lookup: Lookup): PsObject | typeof EOF | typeof CLOSE {
    const { bytes, end } = this;
    for (;;) {
      while (this.pos < end && isSpace(bytes[this.pos])) this.pos += 1;
      if (this.pos >= end) return EOF;
      if (bytes[this.pos] !== 37) break;
      while (this.pos < end && bytes[this.pos] !== 10 && bytes[this.pos] !== 13) {
        this.pos += 1;
      }
    }
    const char = String.fromCharCode(bytes[this.pos]);
    switch (char) {
      case "(":
        return this.readString();
      case ")":
        this.pos += 1;
        return this.next(lookup);
      case "{": {
        this.pos += 1;
        const items: PsObject[] = [];
        for (;;) {
          const item = this.next(lookup);
          if (item === EOF) throw new PsError("syntaxerror", "{");
          if (item === CLOSE) return arr(items, true);
          items.push(item);
        }
      }
      case "}":
        this.pos += 1;
        return CLOSE;
      case "[":
      case "]":
        this.pos += 1;
        return nameOf(char, true);
      case "<": {
        const after = bytes[this.pos + 1];
        if (after === 60) {
          this.pos += 2;
          return nameOf("<<", true);
        }
        this.pos += after === 126 ? 2 : 1;
        return new PsString(after === 126 ? decodeAscii85(this) : decodeHex(this));
      }
      case ">":
        this.pos += bytes[this.pos + 1] === 62 ? 2 : 1;
        return nameOf(">>", true);
      case "/": {
        this.pos += 1;
        const immediate = bytes[this.pos] === 47;
        if (immediate) this.pos += 1;
        const name = this.word();
        this.skipOneSpace();
        return immediate ? lookup(name) : nameOf(name);
      }
    }
    const word = this.word();
    this.skipOneSpace();
    if (NUMBER.test(word)) return Number(word);
    const radix = RADIX.exec(word);
    if (radix) {
      const value = parseInt(radix[2], Number(radix[1]));
      if (Number.isFinite(value)) return value | 0;
    }
    return nameOf(word, true);
  }

  private word(): string {
    const from = this.pos;
    while (
      this.pos < this.end &&
      !isSpace(this.bytes[this.pos]) &&
      !DELIMITERS.has(this.bytes[this.pos])
    ) {
      this.pos += 1;
    }
    return latin1(this.bytes.subarray(from, this.pos));
  }

  /** После слова съедается ровно один пробел: дальше могут идти данные. */
  private skipOneSpace(): void {
    const c = this.bytes[this.pos];
    if (this.pos >= this.end || !isSpace(c)) return;
    this.pos += 1;
    if (c === 13 && this.bytes[this.pos] === 10) this.pos += 1;
  }

  private readString(): PsString {
    const out: number[] = [];
    let depth = 0;
    this.pos += 1;
    for (;;) {
      let c = this.read();
      if (c < 0) throw new PsError("syntaxerror", "(");
      if (c === 40) depth += 1;
      else if (c === 41) {
        if (depth === 0) return new PsString(Uint8Array.from(out));
        depth -= 1;
      } else if (c === 13) {
        if (this.bytes[this.pos] === 10) this.pos += 1;
        c = 10;
      } else if (c === 92) {
        c = this.read();
        if (c === 13 && this.bytes[this.pos] === 10) this.pos += 1;
        if (c === 10 || c === 13) continue;
        if (c >= 48 && c <= 55) {
          let value = c - 48;
          for (let i = 0; i < 2; i += 1) {
            const digit = this.bytes[this.pos];
            if (this.pos >= this.end || digit < 48 || digit > 55) break;
            value = value * 8 + digit - 48;
            this.pos += 1;
          }
          c = value & 255;
        } else c = ESCAPES[c] ?? c;
      }
      out.push(c);
    }
  }

  readLine(): { line: Uint8Array; found: boolean } {
    const from = this.pos;
    while (this.pos < this.end) {
      const c = this.bytes[this.pos];
      if (c === 10 || c === 13) {
        const line = this.bytes.slice(from, this.pos);
        this.skipOneSpace();
        return { line, found: true };
      }
      this.pos += 1;
    }
    return { line: this.bytes.slice(from, this.pos), found: false };
  }

  /** Читает до метки включительно, возвращает данные до неё. */
  until(marker: Uint8Array): Uint8Array {
    const from = this.pos;
    for (let i = from; i + marker.length <= this.end; i += 1) {
      let j = 0;
      while (j < marker.length && this.bytes[i + j] === marker[j]) j += 1;
      if (j === marker.length) {
        this.pos = i + marker.length;
        return this.bytes.subarray(from, i);
      }
    }
    this.pos = this.end;
    return this.bytes.subarray(from, this.end);
  }
}

// ─── Фильтры данных ────────────────────────────────────────

export function decodeHex(src: Source): Uint8Array {
  const out: number[] = [];
  let high = -1;
  for (;;) {
    const c = src.read();
    if (c < 0 || c === 62) break;
    const v = hexValue(c);
    if (v < 0) continue;
    if (high < 0) high = v;
    else {
      out.push(high * 16 + v);
      high = -1;
    }
  }
  if (high >= 0) out.push(high * 16);
  return Uint8Array.from(out);
}

export function decodeAscii85(src: Source): Uint8Array {
  const out: number[] = [];
  let value = 0;
  let count = 0;
  const put = (n: number) => {
    for (let i = 0; i < n; i += 1) {
      out.push(Math.floor(value / 256 ** (3 - i)) & 255);
    }
    value = 0;
    count = 0;
  };
  for (;;) {
    const c = src.read();
    if (c < 0) break;
    if (c === 126) {
      if (src.bytes[src.pos] === 62) src.pos += 1;
      break;
    }
    if (c === 122 && count === 0) out.push(0, 0, 0, 0);
    if (c < 33 || c > 117) continue;
    value = value * 85 + (c - 33);
    count += 1;
    if (count === 5) put(4);
  }
  if (count > 1) {
    const rest = count - 1;
    for (let i = count; i < 5; i += 1) value = value * 85 + 84;
    put(rest);
  }
  return Uint8Array.from(out);
}

export function decodeRunLength(src: Source): Uint8Array {
  const out: number[] = [];
  for (;;) {
    const n = src.read();
    if (n < 0 || n === 128) break;
    if (n < 128) for (let i = 0; i <= n; i += 1) out.push(src.read() & 255);
    else {
      const c = src.read() & 255;
      for (let i = 0; i < 257 - n; i += 1) out.push(c);
    }
  }
  return Uint8Array.from(out);
}

export function decodeLzw(src: Source): Uint8Array {
  const out: number[] = [];
  let table: number[][] = [];
  let bits = 9;
  let buffer = 0;
  let have = 0;
  let previous: number[] | null = null;
  const reset = () => {
    table = Array.from({ length: 258 }, (_, i) => (i < 256 ? [i] : []));
    bits = 9;
    previous = null;
  };
  reset();
  for (;;) {
    while (have < bits) {
      const c = src.read();
      if (c < 0) return Uint8Array.from(out);
      buffer = ((buffer << 8) | c) & 0xffffff;
      have += 8;
    }
    const code = (buffer >> (have - bits)) & ((1 << bits) - 1);
    have -= bits;
    if (code === 257) return Uint8Array.from(out);
    if (code === 256) {
      reset();
      continue;
    }
    const last: number[] | null = previous;
    let entry: number[];
    if (code < table.length) entry = table[code];
    else if (last) entry = [...last, last[0]];
    else return Uint8Array.from(out);
    for (const b of entry) out.push(b);
    if (last) table.push([...last, entry[0]]);
    previous = entry;
    const size = table.length + 1;
    bits = size >= 2048 ? 12 : size >= 1024 ? 11 : size >= 512 ? 10 : 9;
  }
}

interface Huffman {
  counts: number[];
  symbols: number[];
}

function huffman(lengths: number[]): Huffman {
  const counts = new Array<number>(16).fill(0);
  for (const l of lengths) counts[l] += 1;
  counts[0] = 0;
  const offsets = new Array<number>(16).fill(0);
  for (let i = 1; i < 16; i += 1) offsets[i] = offsets[i - 1] + counts[i - 1];
  const symbols: number[] = [];
  lengths.forEach((l, s) => {
    if (l) symbols[offsets[l]++] = s;
  });
  return { counts, symbols };
}

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const CODE_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Распаковка zlib (RFC 1950/1951). В браузере есть только асинхронная,
 *  а программа читает данные прямо посреди выполнения. */
export function decodeFlate(src: Source): Uint8Array {
  const out: number[] = [];
  let buffer = 0;
  let have = 0;
  const bits = (n: number): number => {
    while (have < n) {
      const c = src.read();
      if (c < 0) throw new PsError("ioerror", "FlateDecode");
      buffer |= c << have;
      have += 8;
    }
    const value = buffer & ((1 << n) - 1);
    buffer >>>= n;
    have -= n;
    return value;
  };
  const decode = (h: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; length < 16; length += 1) {
      code |= bits(1);
      const count = h.counts[length];
      if (code - count < first) return h.symbols[index + (code - first)];
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new PsError("ioerror", "FlateDecode");
  };

  src.pos += 2;
  for (let last = 0; !last; ) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      buffer = 0;
      have = 0;
      const n = src.read() | (src.read() << 8);
      src.pos += 2;
      for (let i = 0; i < n; i += 1) out.push(src.read() & 255);
      continue;
    }
    let literals: Huffman;
    let distances: Huffman;
    if (type === 1) {
      literals = huffman(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      );
      distances = huffman(new Array<number>(30).fill(5));
    } else if (type === 2) {
      const literalCount = bits(5) + 257;
      const total = literalCount + bits(5) + 1;
      const codeCount = bits(4) + 4;
      const codeLengths = new Array<number>(19).fill(0);
      for (let i = 0; i < codeCount; i += 1) codeLengths[CODE_ORDER[i]] = bits(3);
      const codes = huffman(codeLengths);
      const lengths: number[] = [];
      while (lengths.length < total) {
        const s = decode(codes);
        if (s < 16) {
          lengths.push(s);
          continue;
        }
        const value = s === 16 ? (lengths[lengths.length - 1] ?? 0) : 0;
        const times = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7);
        for (let i = 0; i < times; i += 1) lengths.push(value);
      }
      literals = huffman(lengths.slice(0, literalCount));
      distances = huffman(lengths.slice(literalCount, total));
    } else throw new PsError("ioerror", "FlateDecode");

    for (;;) {
      const s = decode(literals);
      if (s === 256) break;
      if (s < 256) {
        out.push(s);
        continue;
      }
      const length = LENGTH_BASE[s - 257] + bits(LENGTH_BITS[s - 257]);
      const d = decode(distances);
      const from = out.length - DISTANCE_BASE[d] - bits(d < 2 ? 0 : (d >> 1) - 1);
      for (let i = 0; i < length; i += 1) out.push(out[from + i]);
    }
  }
  src.pos += 4;
  return Uint8Array.from(out);
}
