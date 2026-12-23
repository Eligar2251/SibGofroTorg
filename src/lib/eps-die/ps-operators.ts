// =========================================================
// FILE: src/lib/eps-die/ps-operators.ts
// PostScript: команды языка. Всё, что влияет на линии, сделано честно;
// шрифты, растр, маски и настройки печати только убирают свои операнды.
// =========================================================

import {
  EOF,
  EpsReadError,
  PsArray,
  PsDict,
  PsError,
  PsFile,
  PsMark,
  PsName,
  PsOperator,
  PsSave,
  PsString,
  Source,
  arr,
  decodeAscii85,
  decodeFlate,
  decodeHex,
  decodeLzw,
  decodeRunLength,
  dictOf,
  hexValue,
  keyOf,
  latin1,
  nameOf,
  str,
  toBytes,
  withExec,
  type PsObject,
} from "./ps-core";
import {
  BLACK,
  DEFAULT_CTM,
  DEVICE_SCALE,
  ExitSignal,
  QuitSignal,
  StopSignal,
  Vm,
  apply,
  familyOf,
  invert,
  multiply,
  type GState,
  type Matrix,
  type PsColor,
  type PsPaint,
} from "./ps-vm";

export interface PsResult {
  paints: PsPaint[];
  /** Команды, которые не удалось выполнить. */
  problems: string[];
  /** Сколько раз файл выводил текст шрифтом (он не читается). */
  textCount: number;
}

const MARK = new PsMark();
const OPS: Record<string, (vm: Vm) => void> = {};

function op(names: string, run: (vm: Vm) => void): void {
  for (const name of names.split(" ")) OPS[name] = run;
}
/** Команда не влияет на линии: только убрать её операнды. */
function drop(count: number, names: string): void {
  op(names, (vm) => {
    for (let i = 0; i < count; i += 1) vm.pop();
  });
}
function give(names: string, value: () => PsObject): void {
  op(names, (vm) => vm.push(value()));
}

// ─── Стек ──────────────────────────────────────────────────

drop(1, "pop");
op("dup", (vm) => {
  const v = vm.pop();
  vm.push(v, v);
});
op("exch", (vm) => {
  const b = vm.pop();
  const a = vm.pop();
  vm.push(b, a);
});
op("index", (vm) => {
  const n = vm.num();
  if (n < 0 || n >= vm.stack.length) throw new PsError("rangecheck");
  vm.push(vm.stack[vm.stack.length - 1 - n]);
});
op("roll", (vm) => {
  const [n, j] = vm.nums(2);
  if (n < 0 || n > vm.stack.length) throw new PsError("rangecheck");
  if (n === 0) return;
  const part = vm.stack.splice(vm.stack.length - n, n);
  const shift = ((j % n) + n) % n;
  vm.push(...part.slice(n - shift), ...part.slice(0, n - shift));
});
op("clear", (vm) => {
  vm.stack.length = 0;
});
op("count", (vm) => vm.push(vm.stack.length));
op("mark [ <<", (vm) => vm.push(MARK));
op("cleartomark", (vm) => {
  vm.stack.length = vm.markIndex();
});
op("counttomark", (vm) => vm.push(vm.stack.length - 1 - vm.markIndex()));
/** Всё, что лежит над меткой; сама метка снимается. */
function takeToMark(vm: Vm): PsObject[] {
  const at = vm.markIndex();
  const items = vm.stack.splice(at + 1);
  vm.stack.length = at;
  return items;
}
op("]", (vm) => vm.push(arr(takeToMark(vm))));
op(">>", (vm) => {
  const items = takeToMark(vm);
  if (items.length % 2) throw new PsError("rangecheck");
  const dict = new PsDict(items.length / 2);
  for (let i = 0; i < items.length; i += 2) {
    dict.map.set(keyOf(items[i]), items[i + 1]);
  }
  vm.push(dict);
});

// ─── Арифметика и сравнения ────────────────────────────────

const DEG = 180 / Math.PI;

function math2(name: string, fn: (a: number, b: number) => number): void {
  op(name, (vm) => {
    const [a, b] = vm.nums(2);
    const v = fn(a, b);
    if (!Number.isFinite(v)) throw new PsError("undefinedresult");
    vm.push(v);
  });
}
function math1(name: string, fn: (a: number) => number): void {
  op(name, (vm) => {
    const v = fn(vm.num());
    if (!Number.isFinite(v)) throw new PsError("rangecheck");
    vm.push(v);
  });
}
math2("add", (a, b) => a + b);
math2("sub", (a, b) => a - b);
math2("mul", (a, b) => a * b);
math2("div", (a, b) => a / b);
math2("idiv", (a, b) => Math.trunc(a / b));
math2("mod", (a, b) => a % b);
math2("exp", (a, b) => a ** b);
math2("atan", (a, b) => {
  if (!a && !b) return NaN;
  const v = Math.atan2(a, b) * DEG;
  return v < 0 ? v + 360 : v;
});
math2("bitshift", (a, b) => (b >= 0 ? a << b : a >> -b));
math1("neg", (a) => -a);
math1("abs", Math.abs);
math1("sqrt", Math.sqrt);
math1("ln", Math.log);
math1("log", Math.log10);
math1("ceiling", Math.ceil);
math1("floor", Math.floor);
math1("round", (a) => Math.floor(a + 0.5));
math1("truncate", Math.trunc);
math1("sin", (a) => (a % 180 === 0 ? 0 : Math.sin(a / DEG)));
math1("cos", (a) => ((a - 90) % 180 === 0 ? 0 : Math.cos(a / DEG)));
op("rand", (vm) => {
  vm.random = (vm.random * 16807) % 2147483647;
  vm.push(vm.random);
});
op("srand", (vm) => {
  vm.random = Math.abs(vm.num()) || 1;
});
op("rrand", (vm) => vm.push(vm.random));

function same(a: PsObject, b: PsObject): boolean {
  const isText = (v: PsObject) => v instanceof PsName || v instanceof PsString;
  if (isText(a) && isText(b)) return keyOf(a) === keyOf(b);
  if (a instanceof PsArray && b instanceof PsArray) {
    return a.items === b.items && a.offset === b.offset && a.length === b.length;
  }
  return a === b;
}
op("eq", (vm) => {
  const b = vm.pop();
  vm.push(same(vm.pop(), b));
});
op("ne", (vm) => {
  const b = vm.pop();
  vm.push(!same(vm.pop(), b));
});
function compare(name: string, fn: (difference: number) => boolean): void {
  op(name, (vm) => {
    const b = vm.pop();
    const a = vm.pop();
    if (typeof a === "number" && typeof b === "number") vm.push(fn(a - b));
    else if (a instanceof PsString && b instanceof PsString) {
      const [x, y] = [a.text(), b.text()];
      vm.push(fn(x < y ? -1 : x > y ? 1 : 0));
    } else throw new PsError("typecheck");
  });
}
compare("gt", (d) => d > 0);
compare("ge", (d) => d >= 0);
compare("lt", (d) => d < 0);
compare("le", (d) => d <= 0);

function logic(name: string, fn: (a: number, b: number) => number): void {
  op(name, (vm) => {
    const b = vm.pop();
    const a = vm.pop();
    if (typeof a === "boolean" && typeof b === "boolean") {
      vm.push(fn(Number(a), Number(b)) !== 0);
    } else if (typeof a === "number" && typeof b === "number") vm.push(fn(a, b));
    else throw new PsError("typecheck");
  });
}
logic("and", (a, b) => a & b);
logic("or", (a, b) => a | b);
logic("xor", (a, b) => a ^ b);
op("not", (vm) => {
  const v = vm.pop();
  if (typeof v === "boolean") vm.push(!v);
  else if (typeof v === "number") vm.push(~v);
  else throw new PsError("typecheck");
});
give("true", () => true);
give("false", () => false);
give("null", () => null);

// ─── Управление ────────────────────────────────────────────

op("exec", (vm) => vm.execute(vm.pop()));
op("if", (vm) => {
  const body = vm.pop();
  if (vm.bool()) vm.execute(body);
});
op("ifelse", (vm) => {
  const no = vm.pop();
  const yes = vm.pop();
  vm.execute(vm.bool() ? yes : no);
});
op("for", (vm) => {
  const body = vm.pop();
  const [from, step, to] = vm.nums(3);
  if (step === 0) throw new PsError("rangecheck");
  vm.loop(() => {
    for (let v = from; step > 0 ? v <= to : v >= to; v += step) {
      vm.push(v);
      vm.execute(body);
    }
  });
});
op("repeat", (vm) => {
  const body = vm.pop();
  const n = vm.num();
  vm.loop(() => {
    for (let i = 0; i < n; i += 1) vm.execute(body);
  });
});
op("loop", (vm) => {
  const body = vm.pop();
  if (body instanceof PsArray && !body.length) throw new PsError("limitcheck");
  vm.loop(() => {
    for (;;) vm.execute(body);
  });
});
op("exit", () => {
  throw new ExitSignal();
});
op("stop", () => {
  throw new StopSignal();
});
op("quit", () => {
  throw new QuitSignal();
});
op("stopped", (vm) => {
  const body = vm.pop();
  try {
    vm.execute(body);
    vm.push(false);
  } catch (error) {
    if (error instanceof PsError) {
      const info = vm.systemdict.map.get("$error") as PsDict;
      info.map.set("newerror", true);
      info.map.set("errorname", nameOf(error.errorName));
      info.map.set("command", nameOf(error.command));
    } else if (!(error instanceof StopSignal || error instanceof RangeError)) {
      throw error;
    }
    vm.push(true);
  }
});
op("forall", (vm) => {
  const body = vm.pop();
  const target = vm.pop();
  let items: PsObject[][];
  if (target instanceof PsArray) items = target.list().map((v) => [v]);
  else if (target instanceof PsString) items = Array.from(target.view(), (c) => [c]);
  else if (target instanceof PsDict) {
    items = [...target.map].map(([key, value]) => [
      typeof key === "string" ? nameOf(key) : (key as PsObject),
      value,
    ]);
  } else throw new PsError("typecheck");
  vm.loop(() => {
    for (const values of items) {
      vm.push(...values);
      vm.execute(body);
    }
  });
});
op("countexecstack", (vm) => vm.push(vm.files.length));
op("execstack", (vm) => vm.push(new PsArray(vm.array().items, 0, 0)));

// ─── Словари ───────────────────────────────────────────────

op("dict", (vm) => vm.push(new PsDict(vm.num())));
op("begin", (vm) => vm.dicts.push(vm.dict()));
op("end", (vm) => {
  if (vm.dicts.length <= 3) throw new PsError("dictstackunderflow");
  vm.dicts.pop();
});
op("def", (vm) => {
  const value = vm.pop();
  vm.dicts[vm.dicts.length - 1].map.set(keyOf(vm.pop()), value);
});
op("store", (vm) => {
  const value = vm.pop();
  const key = keyOf(vm.pop());
  (vm.home(key) ?? vm.dicts[vm.dicts.length - 1]).map.set(key, value);
});
op("load", (vm) => {
  const v = vm.find(keyOf(vm.pop()));
  if (v === undefined) throw new PsError("undefined");
  vm.push(v);
});
op("known", (vm) => {
  const key = keyOf(vm.pop());
  vm.push(vm.dict().map.has(key));
});
op("where", (vm) => {
  const home = vm.home(keyOf(vm.pop()));
  if (home) vm.push(home, true);
  else vm.push(false);
});
op("undef", (vm) => {
  const key = keyOf(vm.pop());
  vm.dict().map.delete(key);
});
op("currentdict", (vm) => vm.push(vm.dicts[vm.dicts.length - 1]));
op("countdictstack", (vm) => vm.push(vm.dicts.length));
op("cleardictstack", (vm) => {
  vm.dicts.length = 3;
});
op("dictstack", (vm) => {
  const target = vm.array();
  vm.dicts.forEach((d, i) => {
    target.items[target.offset + i] = d;
  });
  vm.push(new PsArray(target.items, target.offset, vm.dicts.length));
});

// ─── Массивы и строки ──────────────────────────────────────

op("array", (vm) => {
  const n = vm.num();
  if (n < 0 || n > 1_000_000) throw new PsError("rangecheck");
  vm.push(arr(new Array<PsObject>(n).fill(null)));
});
op("string", (vm) => {
  const n = vm.num();
  if (n < 0 || n > 10_000_000) throw new PsError("rangecheck");
  vm.push(new PsString(new Uint8Array(n)));
});
op("packedarray", (vm) => {
  const n = vm.num();
  if (n < 0 || n > vm.stack.length) throw new PsError("rangecheck");
  vm.push(arr(vm.stack.splice(vm.stack.length - n, n)));
});
op("length", (vm) => {
  const v = vm.pop();
  if (v instanceof PsArray || v instanceof PsString) vm.push(v.length);
  else if (v instanceof PsDict) vm.push(v.map.size);
  else if (v instanceof PsName) vm.push(v.name.length);
  else throw new PsError("typecheck");
});
op("maxlength", (vm) => {
  const d = vm.dict();
  vm.push(Math.max(d.max, d.map.size + 100));
});

/** Массив или строка, в которых есть count элементов начиная с from. */
function sequence(v: PsObject, from: PsObject, count = 1): PsArray | PsString {
  if (!(v instanceof PsArray || v instanceof PsString) || typeof from !== "number") {
    throw new PsError("typecheck");
  }
  if (from < 0 || count < 0 || from + count > v.length) throw new PsError("rangecheck");
  return v;
}
op("get", (vm) => {
  const key = vm.pop();
  const target = vm.pop();
  if (target instanceof PsDict) {
    const v = target.map.get(keyOf(key));
    if (v === undefined) throw new PsError("undefined");
    vm.push(v);
    return;
  }
  const v = sequence(target, key);
  const at = v.offset + (key as number);
  vm.push(v instanceof PsArray ? v.items[at] : v.bytes[at]);
});
op("put", (vm) => {
  const value = vm.pop();
  const key = vm.pop();
  const target = vm.pop();
  if (target instanceof PsDict) {
    target.map.set(keyOf(key), value);
    return;
  }
  const v = sequence(target, key);
  const at = v.offset + (key as number);
  if (v instanceof PsArray) v.items[at] = value;
  else v.bytes[at] = Number(value) & 255;
});
function part(v: PsArray | PsString, from: number, count: number): PsArray | PsString {
  return v instanceof PsArray
    ? new PsArray(v.items, v.offset + from, count, v.exec)
    : new PsString(v.bytes, v.offset + from, count, v.exec);
}
op("getinterval", (vm) => {
  const [from, count] = vm.nums(2);
  vm.push(part(sequence(vm.pop(), from, count), from, count));
});
function putAll(target: PsObject, from: number, source: PsObject): PsArray | PsString {
  if (!(source instanceof PsArray || source instanceof PsString)) throw new PsError("typecheck");
  const v = sequence(target, from, source.length);
  if (v instanceof PsString && source instanceof PsString) {
    v.bytes.set(source.view().slice(), v.offset + from);
  } else if (v instanceof PsArray && source instanceof PsArray) {
    source.list().forEach((item, i) => {
      v.items[v.offset + from + i] = item;
    });
  } else throw new PsError("typecheck");
  return part(v, from, source.length);
}
op("putinterval", (vm) => {
  const source = vm.pop();
  const from = vm.num();
  putAll(vm.pop(), from, source);
});
op("copy", (vm) => {
  const v = vm.pop();
  if (typeof v === "number") {
    if (v < 0 || v > vm.stack.length) throw new PsError("rangecheck");
    if (v > 0) vm.push(...vm.stack.slice(-v));
    return;
  }
  const source = vm.pop();
  if (v instanceof PsDict && source instanceof PsDict) {
    for (const [key, value] of source.map) v.map.set(key, value);
    vm.push(v);
  } else vm.push(putAll(v, 0, source));
});
op("aload", (vm) => {
  const a = vm.array();
  for (const item of a.list()) vm.push(item);
  vm.push(a);
});
op("astore", (vm) => {
  const a = vm.array();
  if (a.length > vm.stack.length) throw new PsError("stackunderflow");
  putAll(a, 0, arr(vm.stack.splice(vm.stack.length - a.length, a.length)));
  vm.push(a);
});
op("search", (vm) => {
  const seek = vm.string();
  const text = vm.string();
  const at = text.text().indexOf(seek.text());
  if (at < 0) {
    vm.push(text, false);
    return;
  }
  const after = at + seek.length;
  vm.push(part(text, after, text.length - after), part(text, at, seek.length), part(text, 0, at), true);
});
op("anchorsearch", (vm) => {
  const seek = vm.string();
  const text = vm.string();
  const n = seek.length;
  if (!text.text().startsWith(seek.text())) vm.push(text, false);
  else vm.push(part(text, n, text.length - n), part(text, 0, n), true);
});

// ─── Типы ──────────────────────────────────────────────────

op("cvx", (vm) => vm.push(withExec(vm.pop(), true)));
op("cvlit", (vm) => vm.push(withExec(vm.pop(), false)));
op("xcheck", (vm) => {
  const v = vm.pop();
  vm.push(
    v instanceof PsOperator ||
      ((v instanceof PsName || v instanceof PsArray || v instanceof PsString || v instanceof PsFile) &&
        v.exec),
  );
});
op("rcheck wcheck gcheck scheck", (vm) => {
  vm.pop();
  vm.push(true);
});
op("executeonly noaccess readonly", () => undefined);
op("cvn", (vm) => {
  const s = vm.string();
  vm.push(nameOf(s.text(), s.exec));
});
function toNumber(v: PsObject): number {
  const n = v instanceof PsString ? Number(v.text().trim() || NaN) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new PsError("typecheck");
  return n;
}
op("cvi", (vm) => vm.push(Math.trunc(toNumber(vm.pop()))));
op("cvr", (vm) => vm.push(toNumber(vm.pop())));
function textOf(v: PsObject): string {
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v instanceof PsString) return v.text();
  if (v instanceof PsName || v instanceof PsOperator) return v.name;
  return "--nostringval--";
}
op("cvs", (vm) => {
  const target = vm.string();
  vm.push(putAll(target, 0, str(textOf(vm.pop()))));
});
op("cvrs", (vm) => {
  const target = vm.string();
  const [value, radix] = vm.nums(2);
  const text =
    radix === 10 ? String(value) : (Math.trunc(value) >>> 0).toString(radix).toUpperCase();
  vm.push(putAll(target, 0, str(text)));
});
function typeName(v: PsObject): string {
  if (typeof v === "number") return Number.isInteger(v) ? "integertype" : "realtype";
  if (typeof v === "boolean") return "booleantype";
  if (v === null) return "nulltype";
  if (v instanceof PsOperator) return "operatortype";
  if (v instanceof PsName) return "nametype";
  if (v instanceof PsString) return "stringtype";
  if (v instanceof PsArray) return "arraytype";
  if (v instanceof PsDict) return "dicttype";
  if (v instanceof PsFile) return "filetype";
  return v instanceof PsMark ? "marktype" : "savetype";
}
op("type", (vm) => vm.push(nameOf(typeName(vm.pop()), true)));
/** bind заменяет имена команд самими командами: иначе процедура, которая
 *  переопределяет команду через неё же, вызывала бы себя бесконечно. */
function bindProc(vm: Vm, proc: PsArray, seen: Set<PsObject[]>): void {
  if (seen.has(proc.items)) return;
  seen.add(proc.items);
  for (let i = proc.offset; i < proc.offset + proc.length; i += 1) {
    const item = proc.items[i];
    if (item instanceof PsName && item.exec) {
      const v = vm.find(item.name);
      if (v instanceof PsOperator) proc.items[i] = v;
    } else if (item instanceof PsArray && item.exec) bindProc(vm, item, seen);
  }
}
op("bind", (vm) => {
  const v = vm.top();
  if (v instanceof PsArray) bindProc(vm, v, new Set());
});

// ─── Файлы и потоки ────────────────────────────────────────

op("currentfile", (vm) => {
  const source = vm.files[vm.files.length - 1];
  vm.push(new PsFile(() => source));
});
op("read", (vm) => {
  const c = vm.file().read();
  if (c < 0) vm.push(false);
  else vm.push(c, true);
});
op("readstring", (vm) => {
  const target = vm.string();
  const src = vm.file();
  const n = Math.max(0, Math.min(target.length, src.end - src.pos));
  target.bytes.set(src.bytes.subarray(src.pos, src.pos + n), target.offset);
  src.pos += n;
  vm.push(part(target, 0, n), n === target.length);
});
op("readhexstring", (vm) => {
  const target = vm.string();
  const src = vm.file();
  let n = 0;
  let high = -1;
  while (n < target.length) {
    const c = src.read();
    if (c < 0) break;
    const v = hexValue(c);
    if (v < 0) continue;
    if (high < 0) high = v;
    else {
      target.bytes[target.offset + n] = high * 16 + v;
      n += 1;
      high = -1;
    }
  }
  vm.push(part(target, 0, n), n === target.length);
});
op("readline", (vm) => {
  const target = vm.string();
  const { line, found } = vm.file().readLine();
  if (line.length > target.length) throw new PsError("rangecheck");
  target.bytes.set(line, target.offset);
  vm.push(part(target, 0, line.length), found);
});
op("token", (vm) => {
  const v = vm.pop();
  if (!(v instanceof PsString || v instanceof PsFile)) throw new PsError("typecheck");
  const src = v instanceof PsFile ? v.source : new Source(v.view());
  const token = src.token(vm.lookup);
  if (token === EOF) {
    vm.push(false);
    return;
  }
  if (v instanceof PsString) vm.push(part(v, src.pos, v.length - src.pos));
  vm.push(token, true);
});
op("bytesavailable", (vm) => {
  const src = vm.file();
  vm.push(src.end - src.pos);
});
op("flushfile closefile", (vm) => {
  const src = vm.file();
  // Сам файл закрывать нельзя: за командой могут идти линии.
  if (src !== vm.files[0]) src.pos = src.end;
});
op("status", (vm) => vm.push(vm.pop() instanceof PsFile));
op("fileposition", (vm) => vm.push(vm.file().pos));
op("setfileposition", (vm) => {
  const at = vm.num();
  vm.file().pos = at;
});
drop(1, "resetfile = == print setobjectformat");
op("flush pstack stack", () => undefined);
op("file run", () => {
  throw new PsError("undefinedfilename");
});

function filterData(name: string, src: Source, eodCount: number, eodString: Uint8Array): Uint8Array {
  switch (name) {
    case "ASCII85Decode":
      return decodeAscii85(src);
    case "ASCIIHexDecode":
      return decodeHex(src);
    case "RunLengthDecode":
      return decodeRunLength(src);
    case "LZWDecode":
      return decodeLzw(src);
    case "FlateDecode":
      return decodeFlate(src);
    case "DCTDecode":
      src.until(Uint8Array.of(255, 217));
      return new Uint8Array();
    case "SubFileDecode": {
      const from = src.pos;
      if (eodString.length) {
        // Метка «после N штук» входит в данные, а при N = 0 — нет.
        if (!eodCount) return src.until(eodString);
        for (let i = 0; i < eodCount; i += 1) src.until(eodString);
      } else src.pos = eodCount ? Math.min(src.end, from + eodCount) : src.end;
      return src.bytes.subarray(from, src.pos);
    }
  }
  throw new PsError("undefined", name);
}
/** Данные, которые отдаёт процедура: по куску за вызов, пустой — конец. */
function pieces(vm: Vm, procedure: PsObject): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    vm.execute(procedure);
    const part = vm.string().view().slice();
    if (!part.length) break;
    parts.push(part);
    size += part.length;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
op("filter", (vm) => {
  const name = String(keyOf(vm.pop()));
  let eodCount = 0;
  let eodString = new Uint8Array();
  const top = vm.top();
  if (top instanceof PsDict) {
    vm.pop();
    const count = top.map.get("EODCount");
    const text = top.map.get("EODString");
    if (typeof count === "number") eodCount = count;
    if (text instanceof PsString) eodString = text.view().slice();
  } else if (name === "SubFileDecode") {
    eodString = vm.string().view().slice();
    eodCount = vm.num();
  }
  const input = vm.pop();
  const isProcedure = input instanceof PsArray && input.exec;
  if (!(input instanceof PsFile || input instanceof PsString || isProcedure)) {
    throw new PsError("typecheck");
  }
  vm.push(
    new PsFile(() => {
      const src =
        input instanceof PsFile
          ? input.source
          : new Source(input instanceof PsString ? input.view() : pieces(vm, input));
      return new Source(filterData(name, src, eodCount, eodString));
    }),
  );
});
// Зашифрованная часть шрифта Type 1: буквы не читаем, перешагиваем её.
op("eexec", (vm) => {
  const v = vm.pop();
  if (v instanceof PsFile) v.source.until(toBytes("cleartomark"));
  const font = vm.top();
  if (font instanceof PsDict) {
    vm.pop();
    vm.fonts.map.set(keyOf(font.map.get("FontName") ?? null), font);
  }
});
op("StartData", (vm) => {
  const n = vm.num();
  vm.pop();
  vm.files[vm.files.length - 1].pos += n;
});

// ─── Память, среда, ресурсы ────────────────────────────────

op("save", (vm) => {
  vm.gsave(true);
  vm.push(new PsSave(vm.gstack.length));
});
op("restore", (vm) => {
  const v = vm.pop();
  if (!(v instanceof PsSave)) throw new PsError("typecheck");
  if (vm.gstack.length < v.depth) return;
  vm.g = vm.gstack[v.depth - 1].state;
  vm.gstack.length = v.depth - 1;
});
op("vmstatus", (vm) => vm.push(1, 1_000_000, 100_000_000));
give("usertime realtime", () => Date.now() % 1_000_000);
drop(1, "vmreclaim setvmthreshold setsystemparams setuserparams setpagedevice");
op("setpacking", (vm) => {
  vm.packing = vm.bool();
});
op("currentpacking", (vm) => vm.push(vm.packing));
op("setglobal setshared", (vm) => {
  vm.global = vm.bool();
});
op("currentglobal currentshared", (vm) => vm.push(vm.global));
op("internaldict", (vm) => {
  vm.pop();
  vm.push(vm.category("internaldict"));
});
op("currentuserparams currentsystemparams", (vm) =>
  vm.push(dictOf({ MaxPatternItem: 1_000_000, MaxPatternCache: 1_000_000, MaxFormItem: 1_000_000 })),
);
give("currentpagedevice", () =>
  dictOf({
    PageSize: arr([612, 792]),
    HWResolution: arr([72 * DEVICE_SCALE, 72 * DEVICE_SCALE]),
  }),
);
op("showpage copypage erasepage", (vm) => vm.newPath());
op("handleerror", () => undefined);

op("defineresource", (vm) => {
  const category = keyOf(vm.pop());
  const value = vm.pop();
  vm.category(category).map.set(keyOf(vm.pop()), value);
  vm.push(value);
});
op("undefineresource", (vm) => {
  const category = keyOf(vm.pop());
  vm.category(category).map.delete(keyOf(vm.pop()));
});
op("findresource", (vm) => {
  const category = keyOf(vm.pop());
  const key = vm.pop();
  const v = category === "Font" ? findFont(vm, key) : vm.category(category).map.get(keyOf(key));
  if (v === undefined) throw new PsError("undefinedresource");
  vm.push(v);
});
op("resourcestatus", (vm) => {
  const category = keyOf(vm.pop());
  if (vm.category(category).map.has(keyOf(vm.pop()))) vm.push(0, 0, true);
  else vm.push(false);
});
op("resourceforall", (vm) => {
  const category = keyOf(vm.pop());
  vm.pop();
  const body = vm.pop();
  vm.pop();
  vm.loop(() => {
    for (const key of [...vm.category(category).map.keys()]) {
      vm.push(str(String(key)));
      vm.execute(body);
    }
  });
});

// ─── Координаты ────────────────────────────────────────────

function matrixOf(v: PsObject): Matrix {
  if (!(v instanceof PsArray) || v.length !== 6) throw new PsError("typecheck");
  const m = v.list();
  if (m.some((item) => typeof item !== "number")) throw new PsError("typecheck");
  return m as Matrix;
}
/** translate/scale/rotate: меняют координаты либо данную матрицу. */
function transformOp(name: string, count: number, build: (args: number[]) => Matrix): void {
  op(name, (vm) => {
    const target = vm.top() instanceof PsArray ? vm.pop() : null;
    const m = build(vm.nums(count));
    if (target) vm.push(putAll(target, 0, arr(m)));
    else vm.g.ctm = multiply(m, vm.g.ctm);
  });
}
transformOp("translate", 2, ([x, y]) => [1, 0, 0, 1, x, y]);
transformOp("scale", 2, ([x, y]) => [x, 0, 0, y, 0, 0]);
transformOp("rotate", 1, ([deg]) => {
  // Повороты на 90° — точно, без хвостов вида 6e-17.
  const tidy = (v: number) => (deg % 90 === 0 ? Math.round(v) : v);
  const cos = tidy(Math.cos(deg / DEG));
  const sin = tidy(Math.sin(deg / DEG));
  return [cos, sin, -sin, cos, 0, 0];
});
give("matrix", () => arr([1, 0, 0, 1, 0, 0]));
op("identmatrix", (vm) => vm.push(putAll(vm.pop(), 0, arr([1, 0, 0, 1, 0, 0]))));
op("defaultmatrix", (vm) => vm.push(putAll(vm.pop(), 0, arr([...DEFAULT_CTM]))));
op("currentmatrix", (vm) => vm.push(putAll(vm.pop(), 0, arr([...vm.g.ctm]))));
op("initmatrix", (vm) => {
  vm.g.ctm = [...DEFAULT_CTM];
});
op("setmatrix", (vm) => {
  vm.g.ctm = matrixOf(vm.pop());
});
op("concat", (vm) => {
  vm.g.ctm = multiply(matrixOf(vm.pop()), vm.g.ctm);
});
op("concatmatrix", (vm) => {
  const target = vm.pop();
  const b = matrixOf(vm.pop());
  vm.push(putAll(target, 0, arr(multiply(matrixOf(vm.pop()), b))));
});
op("invertmatrix", (vm) => {
  const target = vm.pop();
  vm.push(putAll(target, 0, arr(invert(matrixOf(vm.pop())))));
});
function pointOp(name: string, inverse: boolean, distance: boolean): void {
  op(name, (vm) => {
    const given = vm.top() instanceof PsArray ? matrixOf(vm.pop()) : vm.g.ctm;
    const [x, y] = vm.nums(2);
    const m = inverse ? invert(given) : given;
    vm.push(...apply(distance ? [m[0], m[1], m[2], m[3], 0, 0] : m, x, y));
  });
}
pointOp("transform", false, false);
pointOp("dtransform", false, true);
pointOp("itransform", true, false);
pointOp("idtransform", true, true);

// ─── Контуры ───────────────────────────────────────────────

op("newpath", (vm) => vm.newPath());
op("moveto", (vm) => {
  const [x, y] = vm.nums(2);
  vm.moveTo(x, y);
});
op("rmoveto", (vm) => {
  const [dx, dy] = vm.nums(2);
  const [x, y] = vm.current();
  vm.moveTo(x + dx, y + dy);
});
op("lineto", (vm) => {
  const [x, y] = vm.nums(2);
  vm.lineTo(x, y);
});
op("rlineto", (vm) => {
  const [dx, dy] = vm.nums(2);
  const [x, y] = vm.current();
  vm.lineTo(x + dx, y + dy);
});
op("curveto", (vm) => {
  const [a, b, c, d, x, y] = vm.nums(6);
  vm.curveTo(a, b, c, d, x, y);
});
op("rcurveto", (vm) => {
  const [a, b, c, d, dx, dy] = vm.nums(6);
  const [x, y] = vm.current();
  vm.curveTo(x + a, y + b, x + c, y + d, x + dx, y + dy);
});
op("arc", (vm) => {
  const [x, y, r, a, b] = vm.nums(5);
  vm.arc(x, y, r, a, b, false);
});
op("arcn", (vm) => {
  const [x, y, r, a, b] = vm.nums(5);
  vm.arc(x, y, r, a, b, true);
});
/** Скругление угла радиусом r: прямая до касания и дуга. */
function tangentArc(vm: Vm): number[] {
  const [x1, y1, x2, y2, r] = vm.nums(5);
  const [x0, y0] = vm.current();
  const before = Math.hypot(x0 - x1, y0 - y1);
  const after = Math.hypot(x2 - x1, y2 - y1);
  const [ux, uy] = [(x0 - x1) / before, (y0 - y1) / before];
  const [vx, vy] = [(x2 - x1) / after, (y2 - y1) / after];
  const cross = ux * vy - uy * vx;
  if (!before || !after || Math.abs(cross) < 1e-9) {
    vm.lineTo(x1, y1);
    return [x1, y1, x1, y1];
  }
  const half = Math.acos(Math.min(1, Math.max(-1, ux * vx + uy * vy))) / 2;
  const t = r / Math.tan(half);
  const [ax, ay, bx, by] = [x1 + ux * t, y1 + uy * t, x1 + vx * t, y1 + vy * t];
  const toCenter = r / Math.sin(half) / Math.hypot(ux + vx, uy + vy);
  const [cx, cy] = [x1 + (ux + vx) * toCenter, y1 + (uy + vy) * toCenter];
  const angle = (x: number, y: number) => Math.atan2(y - cy, x - cx) * DEG;
  vm.arc(cx, cy, r, angle(ax, ay), angle(bx, by), cross > 0);
  return [ax, ay, bx, by];
}
op("arcto", (vm) => vm.push(...tangentArc(vm)));
op("arct", (vm) => {
  tangentArc(vm);
});
op("closepath", (vm) => vm.closePath());
op("currentpoint", (vm) => vm.push(...vm.current()));
op("clip eoclip initclip flattenpath reversepath strokepath", () => undefined);
op("clippath", (vm) => {
  vm.newPath();
  vm.rect(-14400, -14400, 28800, 28800);
});

/** Точки отрезка или кривой в координатах программы. */
function userPoints(vm: Vm, segment: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < segment.length; i += 2) {
    out.push(...vm.user(segment[i], segment[i + 1]));
  }
  return out;
}
op("pathbbox", (vm) => {
  let box: number[] | null = null;
  for (const s of vm.g.path) {
    for (const segment of [s.start, ...s.segments]) {
      const p = userPoints(vm, segment);
      for (let i = 0; i < p.length; i += 2) {
        box = box
          ? [Math.min(box[0], p[i]), Math.min(box[1], p[i + 1]), Math.max(box[2], p[i]), Math.max(box[3], p[i + 1])]
          : [p[i], p[i + 1], p[i], p[i + 1]];
      }
    }
  }
  if (!box) throw new PsError("nocurrentpoint");
  vm.push(...box);
});
op("pathforall", (vm) => {
  const close = vm.pop();
  const curve = vm.pop();
  const line = vm.pop();
  const move = vm.pop();
  const { path } = vm.copyState();
  vm.loop(() => {
    for (const s of path) {
      vm.push(...userPoints(vm, s.start));
      vm.execute(move);
      for (const segment of s.segments) {
        vm.push(...userPoints(vm, segment));
        vm.execute(segment.length === 2 ? line : curve);
      }
      if (s.closed) vm.execute(close);
    }
  });
});
op("stroke", (vm) => vm.paint("stroke"));
op("fill eofill", (vm) => vm.paint("fill"));

/** Построить отдельный контур, не трогая текущий, и провести его. */
function isolated(vm: Vm, kind: "stroke" | "fill", build: () => void): void {
  vm.gsave();
  try {
    vm.newPath();
    build();
    vm.paint(kind);
  } finally {
    vm.grestore();
  }
}
function takeRects(vm: Vm): number[] {
  return vm.top() instanceof PsArray ? vm.array().list().map(Number) : vm.nums(4);
}
function rectOp(name: string, kind: "stroke" | "fill"): void {
  op(name, (vm) => {
    if (vm.top() instanceof PsArray && matrixLike(vm)) vm.pop();
    const v = takeRects(vm);
    isolated(vm, kind, () => {
      for (let i = 0; i + 3 < v.length; i += 4) vm.rect(v[i], v[i + 1], v[i + 2], v[i + 3]);
    });
  });
}
/** У rectstroke бывает последним операндом матрица для толщины линии. */
function matrixLike(vm: Vm): boolean {
  const below = vm.stack[vm.stack.length - 2];
  const top = vm.top();
  return (
    top instanceof PsArray &&
    top.length === 6 &&
    (typeof below === "number" || below instanceof PsArray)
  );
}
rectOp("rectstroke", "stroke");
rectOp("rectfill", "fill");
op("rectclip", (vm) => {
  takeRects(vm);
  vm.newPath();
});
function userPathOp(name: string, kind: "stroke" | "fill"): void {
  op(name, (vm) => {
    const body = withExec(vm.array(), true);
    isolated(vm, kind, () => vm.execute(body));
  });
}
userPathOp("ustroke", "stroke");
userPathOp("ufill", "fill");
userPathOp("ueofill", "fill");
op("uappend", (vm) => vm.execute(withExec(vm.array(), true)));
op("ucache", () => undefined);
drop(4, "setbbox");

// ─── Состояние рисования ───────────────────────────────────

op("gsave", (vm) => vm.gsave());
op("grestore", (vm) => vm.grestore());
op("grestoreall", (vm) => {
  while (vm.gstack.length && !vm.gstack[vm.gstack.length - 1].save) vm.grestore();
  vm.grestore();
});
/** Сохранённые состояния рисования: на стеке их представляет словарь. */
const savedStates = new WeakMap<PsDict, GState>();
op("gstate", (vm) => {
  const slot = new PsDict();
  savedStates.set(slot, vm.copyState());
  vm.push(slot);
});
op("currentgstate", (vm) => {
  const slot = vm.dict();
  savedStates.set(slot, vm.copyState());
  vm.push(slot);
});
op("setgstate", (vm) => {
  const state = savedStates.get(vm.dict());
  if (!state) throw new PsError("typecheck");
  vm.g = state;
  vm.g = vm.copyState();
});
op("initgraphics", (vm) => {
  vm.newPath();
  Object.assign(vm.g, {
    ctm: [...DEFAULT_CTM],
    paint: BLACK,
    lineWidth: 1,
    dash: [],
    dashOffset: 0,
  });
});
function stateNumber(name: string, key: "lineWidth" | "cap" | "join" | "miter" | "flat"): void {
  op(`set${name}`, (vm) => {
    vm.g[key] = vm.num();
  });
  op(`current${name}`, (vm) => vm.push(vm.g[key]));
}
stateNumber("linewidth", "lineWidth");
stateNumber("linecap", "cap");
stateNumber("linejoin", "join");
stateNumber("miterlimit", "miter");
stateNumber("flat", "flat");
op("setdash", (vm) => {
  const offset = vm.num();
  const dash = vm.array().list().map(Number);
  vm.g.dash = dash.some((d) => d > 0) ? dash : [];
  vm.g.dashOffset = offset;
});
op("currentdash", (vm) => vm.push(arr(vm.g.dash.slice()), vm.g.dashOffset));

// ─── Цвет ──────────────────────────────────────────────────

function colorOp(name: string, space: string, count: number): void {
  op(name, (vm) => vm.setColor(nameOf(space), vm.nums(count)));
}
colorOp("setgray", "DeviceGray", 1);
colorOp("setrgbcolor", "DeviceRGB", 3);
colorOp("setcmykcolor", "DeviceCMYK", 4);
op("sethsbcolor", (vm) => {
  const [h, s, v] = vm.nums(3);
  const channel = (n: number) => {
    const k = (n + h * 6) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  vm.setColor(nameOf("DeviceRGB"), [channel(5), channel(3), channel(1)]);
});
op("setcolorspace", (vm) => {
  const space = vm.pop();
  const family = familyOf(space);
  const start = family === "Separation" || family === "DeviceN" ? 1 : 0;
  const values = new Array<number>(vm.componentCount(space)).fill(start);
  if (/CMYK/.test(family)) values[3] = 1;
  vm.setColor(space, values);
});
op("setcolor", (vm) => {
  const { space } = vm.g.paint;
  if (vm.top() instanceof PsDict) {
    vm.pop();
    vm.g.paint = { color: "#808080", spot: "", space, values: [] };
  } else vm.setColor(space, vm.nums(vm.componentCount(space)));
});
op("currentcolorspace", (vm) => {
  const { space } = vm.g.paint;
  vm.push(space instanceof PsArray ? space : arr([space]));
});
op("currentcolor", (vm) => vm.push(...vm.g.paint.values));
op("currentgray", (vm) => {
  const [r, g, b] = vm.rgb();
  vm.push(0.3 * r + 0.59 * g + 0.11 * b);
});
op("currentrgbcolor", (vm) => vm.push(...vm.rgb()));
op("currenthsbcolor", (vm) => {
  const [r, g, b] = vm.rgb();
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  vm.push(h / 6, max ? d / max : 0, max);
});
op("currentcmykcolor", (vm) => {
  const { space, values } = vm.g.paint;
  if (familyOf(space) === "DeviceCMYK") vm.push(...values);
  else {
    const rgb = vm.rgb();
    const k = 1 - Math.max(...rgb);
    vm.push(...rgb.map((v) => 1 - v - k), k);
  }
});
drop(1, "makepattern");
op("setpattern", (vm) => {
  vm.pop();
  vm.g.paint = { ...vm.g.paint, color: "#808080", spot: "" };
});
drop(
  1,
  "shfill setoverprint setstrokeadjust setsmoothness sethalftone settransfer setblackgeneration setundercolorremoval setcolorrendering setcachelimit",
);
drop(3, "setscreen");
drop(4, "setcolortransfer");
drop(12, "setcolorscreen");
const emptyProc = () => arr([], true);
give("currentoverprint currentstrokeadjust", () => false);
give("currentsmoothness", () => 0.02);
give("currenttransfer currentblackgeneration currentundercolorremoval", emptyProc);
op("currentscreen", (vm) => vm.push(60, 45, emptyProc()));
op("currentcolorscreen", (vm) => {
  for (let i = 0; i < 4; i += 1) vm.push(60, 45, emptyProc());
});
op("currentcolortransfer", (vm) => {
  for (let i = 0; i < 4; i += 1) vm.push(emptyProc());
});
give("currenthalftone", () =>
  dictOf({ HalftoneType: 1, Frequency: 60, Angle: 45, SpotFunction: emptyProc() }),
);
give("currentcolorrendering", () => new PsDict());

// ─── Растр: пикселей не нужно, но данные надо прочитать ────

function skipImage(vm: Vm, bytesNeeded: number, sources: PsObject[]): void {
  for (const source of sources) {
    if (source instanceof PsFile) {
      const src = source.source;
      src.pos = Math.min(src.end, src.pos + bytesNeeded);
    } else if (source instanceof PsArray) {
      for (let got = 0; got < bytesNeeded; ) {
        vm.execute(source);
        const n = vm.string().length;
        if (!n) break;
        got += n;
      }
    }
  }
}
function imageByDict(vm: Vm): void {
  const outer = vm.dict();
  const inner = outer.map.get("DataDict");
  const d = inner instanceof PsDict ? inner : outer;
  const get = (key: string, fallback: number) => {
    const v = d.map.get(key);
    return typeof v === "number" ? v : fallback;
  };
  const decode = d.map.get("Decode");
  const comps = decode instanceof PsArray ? Math.max(1, decode.length / 2) : 1;
  const source = d.map.get("DataSource") ?? null;
  const many = source instanceof PsArray && !source.exec ? source.list() : [source];
  const perSource = many.length > 1 ? 1 : comps;
  const row = Math.ceil((get("Width", 0) * get("BitsPerComponent", 1) * perSource) / 8);
  skipImage(vm, row * get("Height", 0), many);
}
op("image", (vm) => {
  if (vm.top() instanceof PsDict) return imageByDict(vm);
  const source = vm.pop();
  vm.pop();
  const [w, h, bits] = vm.nums(3);
  skipImage(vm, Math.ceil((w * bits) / 8) * h, [source]);
});
op("imagemask", (vm) => {
  if (vm.top() instanceof PsDict) return imageByDict(vm);
  const source = vm.pop();
  vm.pop();
  vm.pop();
  const [w, h] = vm.nums(2);
  skipImage(vm, Math.ceil(w / 8) * h, [source]);
});
op("colorimage", (vm) => {
  const comps = vm.num();
  const multi = vm.bool();
  const sources: PsObject[] = [];
  for (let i = 0; i < (multi ? comps : 1); i += 1) sources.unshift(vm.pop());
  vm.pop();
  const [w, h, bits] = vm.nums(3);
  skipImage(vm, Math.ceil((w * bits * (multi ? 1 : comps)) / 8) * h, sources);
});
op("execform", (vm) => {
  const form = vm.dict();
  vm.gsave();
  try {
    const matrix = form.map.get("Matrix");
    if (matrix !== undefined) vm.g.ctm = multiply(matrixOf(matrix), vm.g.ctm);
    vm.push(form);
    vm.execute(form.map.get("PaintProc") ?? null);
  } finally {
    vm.grestore();
  }
});

// ─── Шрифты: буквы не рисуем, но прологи обязаны отработать ─

function notdefEncoding(): PsArray {
  return arr(new Array<PsObject>(256).fill(nameOf(".notdef")));
}
function findFont(vm: Vm, key: PsObject): PsDict {
  const known = vm.fonts.map.get(keyOf(key));
  if (known instanceof PsDict) return known;
  const font = dictOf({
    FontType: 1,
    FontName: key,
    FontMatrix: arr([0.001, 0, 0, 0.001, 0, 0]),
    FontBBox: arr([0, -200, 1000, 800]),
    Encoding: notdefEncoding(),
    CharStrings: new PsDict(),
    Private: new PsDict(),
    FontInfo: new PsDict(),
    PaintType: 0,
    FID: MARK,
  });
  vm.fonts.map.set(keyOf(key), font);
  return font;
}
op("findfont", (vm) => vm.push(findFont(vm, vm.pop())));
op("definefont", (vm) => {
  const font = vm.dict();
  font.map.set("FID", MARK);
  vm.fonts.map.set(keyOf(vm.pop()), font);
  vm.push(font);
});
op("undefinefont", (vm) => {
  vm.fonts.map.delete(keyOf(vm.pop()));
});
op("composefont", (vm) => {
  vm.pop();
  vm.pop();
  vm.push(findFont(vm, vm.pop()));
});
function scaledFont(font: PsDict, by: PsObject): PsDict {
  const m: Matrix = typeof by === "number" ? [by, 0, 0, by, 0, 0] : matrixOf(by);
  const copy = new PsDict(font.max);
  for (const [key, value] of font.map) copy.map.set(key, value);
  const own = font.map.get("FontMatrix");
  copy.map.set("FontMatrix", arr(own === undefined ? m : multiply(matrixOf(own), m)));
  return copy;
}
op("scalefont makefont", (vm) => {
  const by = vm.pop();
  vm.push(scaledFont(vm.dict(), by));
});
op("setfont", (vm) => {
  vm.g.font = vm.dict();
});
op("selectfont", (vm) => {
  const by = vm.pop();
  vm.g.font = scaledFont(findFont(vm, vm.pop()), by);
});
op("currentfont rootfont", (vm) =>
  vm.push(vm.g.font ?? findFont(vm, nameOf("Helvetica"))),
);
op("stringwidth", (vm) => {
  const n = vm.string().length;
  const m = vm.g.font?.map.get("FontMatrix");
  vm.push(n * 500 * (m === undefined ? 0.01 : Math.abs(matrixOf(m)[0])), 0);
});
/** Вывод текста: операндов у каждой команды своё число. */
function textOp(names: string, operands: number): void {
  op(names, (vm) => {
    for (let i = 0; i < operands; i += 1) vm.pop();
    vm.textCount += 1;
  });
}
textOp("show glyphshow", 1);
textOp("kshow cshow xshow yshow xyshow", 2);
textOp("ashow", 3);
textOp("widthshow", 4);
textOp("awidthshow", 6);
drop(2, "charpath setcharwidth");
drop(6, "setcachedevice");
drop(10, "setcachedevice2");

// ─── Команды старого Illustrator без описания в файле ──────
// Некоторые САПР сохраняют «EPS» короткими командами AI и не кладут в
// файл их описание. Подключаются, только если в файле имя не определено.

const AI_OPS: Record<string, (vm: Vm) => void> = {};
function ai(names: string, run: (vm: Vm) => void): void {
  for (const name of names.split(" ")) AI_OPS[name] = run;
}
function aiPaint(name: string, close: boolean, fill: boolean, stroke: boolean): void {
  ai(name, (vm) => {
    if (close) vm.closePath();
    if (fill) {
      const { path, point } = vm.copyState();
      vm.paint("fill", vm.g.aiFill ?? BLACK);
      if (stroke) Object.assign(vm.g, { path, point });
    }
    if (stroke) vm.paint("stroke");
    vm.newPath();
  });
}
ai("m", OPS.moveto);
ai("l L", OPS.lineto);
ai("c C", OPS.curveto);
ai("v V", (vm) => {
  const [c, d, x, y] = vm.nums(4);
  const [a, b] = vm.current();
  vm.curveTo(a, b, c, d, x, y);
});
ai("y Y", (vm) => {
  const [a, b, x, y] = vm.nums(4);
  vm.curveTo(a, b, x, y, x, y);
});
aiPaint("n N", false, false, false);
aiPaint("s", true, false, true);
aiPaint("S", false, false, true);
aiPaint("f", true, true, false);
aiPaint("F", false, true, false);
aiPaint("b", true, true, true);
aiPaint("B", false, true, true);
ai("w", OPS.setlinewidth);
ai("d", OPS.setdash);
function aiColor(names: string, fill: boolean, space: string, count: number, named = false): void {
  ai(names, (vm) => {
    // У смесевых красок после CMYK идут название и ослабление.
    const tint = named ? vm.num() : 0;
    const spot = named ? String(keyOf(vm.pop())) : "";
    const values = vm.nums(count).map((v) => v * (1 - tint));
    const paint: PsColor = { ...vm.resolve(nameOf(space), values), space: nameOf(space), values };
    if (spot) paint.spot = spot;
    if (fill) vm.g.aiFill = paint;
    else vm.g.paint = paint;
  });
}
aiColor("G", false, "DeviceGray", 1);
aiColor("g", true, "DeviceGray", 1);
aiColor("K", false, "DeviceCMYK", 4);
aiColor("k", true, "DeviceCMYK", 4);
aiColor("XA", false, "DeviceRGB", 3);
aiColor("Xa", true, "DeviceRGB", 3);
aiColor("X", false, "DeviceCMYK", 4, true);
aiColor("x", true, "DeviceCMYK", 4, true);
ai("i j J M A O R D Ap XR", OPS.pop);
ai("u U *u *U q Q W h H LB", () => undefined);

// ─── Вход ──────────────────────────────────────────────────

/** Находит саму программу: у EPS из Windows перед ней бывает заголовок с
 *  картинкой для предпросмотра. */
function programOf(bytes: Uint8Array): Source {
  let start = 0;
  let end = bytes.length;
  if (latin1(bytes.subarray(0, 4)) === "\xc5\xd0\xd3\xc6") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    start = view.getUint32(4, true);
    end = Math.min(end, start + view.getUint32(8, true));
  }
  const head = latin1(bytes.subarray(start, Math.min(end, start + 2048)));
  if (head.includes("%PDF-")) {
    throw new EpsReadError(
      "Внутри файла PDF, а не EPS. Сохраните макет в формате EPS (Encapsulated PostScript)",
    );
  }
  // Первую строку «%!PS» почтовые программы иногда теряют.
  const at = head.search(/%!|%%(BoundingBox|Creator|Title)/);
  if (at < 0) {
    throw new EpsReadError("Это не EPS: в файле нет программы PostScript");
  }
  return new Source(bytes, start + at, end);
}

/** Выполняет EPS и возвращает все проведённые линии и заливки. */
export function readPostScript(bytes: Uint8Array): PsResult {
  const source = programOf(bytes);
  const vm = new Vm(AI_OPS);
  const system = vm.systemdict.map;
  for (const [name, run] of Object.entries(OPS)) {
    system.set(name, new PsOperator(name, run as (vm: never) => void));
  }
  // Обобщённая категория ресурсов: готовых шрифтов и таблиц у нас нет.
  const absent = new PsOperator("ResourceStatus", ((machine: Vm) => {
    machine.pop();
    machine.push(false);
  }) as (vm: never) => void);
  vm.category("Category").map.set("Generic", dictOf({ ResourceStatus: absent }));
  vm.category("ProcSet").map.set("CIDInit", new PsDict());
  const constants: Record<string, PsObject> = {
    systemdict: vm.systemdict,
    globaldict: vm.globaldict,
    shareddict: vm.globaldict,
    userdict: vm.userdict,
    FontDirectory: vm.fonts,
    SharedFontDirectory: vm.fonts,
    GlobalFontDirectory: vm.fonts,
    StandardEncoding: notdefEncoding(),
    ISOLatin1Encoding: notdefEncoding(),
    $error: dictOf({
      newerror: false,
      errorname: null,
      command: null,
      ostack: arr([]),
      estack: arr([]),
      dstack: arr([]),
    }),
    errordict: dictOf({ handleerror: system.get("handleerror") ?? null }),
    statusdict: dictOf({ product: str("SibGofroTorg"), revision: 1, jobname: str("") }),
    // Уровень 2: в файле включаются более простые ветки, без шейдеров.
    languagelevel: 2,
    version: str("2017"),
    product: str("SibGofroTorg"),
    revision: 1,
    serialnumber: 1,
  };
  for (const [name, value] of Object.entries(constants)) system.set(name, value);
  try {
    vm.run(source, true);
  } catch (error) {
    if (!(error instanceof QuitSignal)) throw error;
  }
  return {
    paints: vm.paints,
    problems: [...vm.problems].map(([text, n]) => (n > 1 ? `${text} (×${n})` : text)),
    textCount: vm.textCount,
  };
}
