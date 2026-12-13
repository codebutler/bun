// What is reported while a loop is analyzed stays reported, also under a name that turns out to be made from itself: nothing is checked again with the same types.
import { expect, test } from "bun:test";
import { bunEnv, bunExe, tempDir } from "harness";
import { run } from "../../aot/harness/run";

const tsconfig = JSON.stringify({
  compilerOptions: { strict: true, noEmit: true, target: "esnext", module: "esnext", lib: ["esnext"], types: [] },
});

// The exit code too: a check that crashed reports no error.
const check = async (program: string) => {
  using dir = tempDir("check-reports-of-loops-around-cycles", { "tsconfig.json": tsconfig, "main.ts": program });
  const { stdout, stderr, exitCode } = await run([bunExe(), "check", "--no-pretty"], String(dir), {
    ...bunEnv,
    NO_COLOR: "1",
  });
  const told = (stdout + stderr).matchAll(/^main\.ts(\(\d+,\d+\)): error (TS\d+)/gm);
  return { errors: [...told].map(([, at, code]) => `${at} ${code}`), exitCode };
};

const program = `interface L { v: number; go(): L; pick(x: string): number; pick(x: number): string; pick(x: unknown): L }
declare const n: number; declare const c: boolean; declare const l: L; declare function over(x: string): number; declare function over(x: number): string; declare function over(x: unknown): boolean;
export function spread(b: any) { let a = []; let d = []; for (let i = 0; i < n; i++) { a = [...a, d]; d = d.slice(1); var t = [...a, b]; a = over(t as any); } }
export function tested() { let a; let b: L | undefined = l; let d = []; for (let i = 0; i < n; i++) { if (d) { b = b!.pick(d as never as unknown); } let t = d.concat(1 as any); d = over(t as any); a = b.toString(); d = [...d, a]; } }
export function copied() { let a = []; let b; for (let i = 0; i < n; i++) { b = b; a = a.filter(Boolean); let t = b; if (c) b = t; b = l.pick(b); if (a === null) continue; const u = a.toString(); b = u; } }
`;

// The errors are those of TypeScript 7.0.2.
test.concurrent("what a loop reports around names that are made from themselves", async () => {
  const { errors, exitCode } = await check(program);
  expect(errors).toEqual([
    "(3,50) TS7034",
    "(3,107) TS7005",
    "(3,123) TS7022",
    "(3,138) TS2322",
    "(4,65) TS7034",
    "(4,124) TS7005",
    "(4,154) TS7022",
    "(4,158) TS7005",
    "(4,178) TS2322",
    "(5,32) TS7034",
    "(5,88) TS7005",
    "(5,111) TS7022",
  ]);
  expect(exitCode).toBe(1);
});

// A name in each loop is assigned another type by a request in between, so nothing that read it is kept for the next
// visit. The second visit of a check in a loop is the same visit: it has the types of the first.
const assignedMeanwhile = `interface L { v: number }
declare const c: boolean; declare const l: L; declare function over(x: string): number; declare function over(x: number): string; declare function over(x: unknown): boolean;
declare function cb<T>(f: (x: T) => T, x: T): T; declare function take(q?: never[]): void;
export function once() { let b = 0; let d = null; for (const x of [1, 2]) { for (const k in l) { d; } const t = over(d); d = [t]; d = cb(x => b, d); } return b; }
export function first() { let e: L | undefined = l; var a; do { a = a.concat(a); let t: typeof e = a; a = t; e = [take(a)]; if (typeof e === "number") { e = e.toFixed(); } else { a = e; } } while (c); }
`;

// The errors are those of TypeScript 7.0.2 and 7.1: `b` in `once` has one TS2322, and the argument of `take` has its TS2345.
test.concurrent("what a loop reports below a name that was assigned another type meanwhile", async () => {
  const { errors, exitCode } = await check(assignedMeanwhile);
  expect(errors).toEqual([
    "(4,109) TS7022",
    "(4,143) TS2322",
    "(5,69) TS18048",
    "(5,71) TS2339",
    "(5,110) TS2741",
    "(5,120) TS2345",
    "(5,120) TS2740",
    "(5,160) TS2339",
  ]);
  expect(exitCode).toBe(1);
});

// A loop resolves a call again and again from the types it has collected so far, and stores none of those signatures.
// A callback still keeps what its first contextual check assigned: the types of its parameters and its return type.
// And a call that no candidate accepted is deferred with its callbacks, whichever of those resolutions failed.
const assignedOnce = `declare function gen<T>(x: T): T;
declare function cb<T>(f: (x: T) => T, x: T): T;
export function f() { let b = 0; let d = null; for (const x of [1, 2]) { d; const t = gen(d); d = [t]; d = gen(cb(y => b, d)); } return b; }
`;
const assignedOnceInEachCall = `declare function gen<T>(x: T): T;
declare function cb<T>(f: (x: T) => T, x: T): T;
export function f() { let b = 0; let d = null; for (const x of [1, 2]) { d; const t = gen(d); d = [t]; d = gen(cb(y => b, d)); d = gen(cb(y => b, d)); } return b; }
`;
// TypeScript accepts this one: the only error is the one it expects.
const assignedOnceWithoutErrors = `declare function gen<T>(x: T): T;
declare function cb<T>(f: (x: T) => T, x: T): T;
export function f() { let b = 0; let d = null; for (const x of [1, 2]) { d;
 // @ts-expect-error TS7022
 const t = gen(d); d = [t];
 d = gen(cb(y => [1], d));
 d = gen(cb(y => [1], d));
 } return b; }
`;
const deferredCall = `interface A { k: 1; next(): B; make: new () => B; later(): Promise<B> }
interface B { k: 2; next(): C; make: new () => C; later(): Promise<C> }
interface C { k: 3; next(): A; make: new () => A; later(): Promise<A> }
interface L { v: number; go(): L; pick(x: string): number; pick(x: number): string; pick(x: unknown): L }
declare const n: number;
declare const second: B;
declare const l: L;
declare const anyf: any;
declare function pred<T, S extends T>(xs: T[], p: (v: T) => v is S): S[];
export function f0() { let a: L | string | number | L[] = l; let b: A | B = second; let d: string | number = 1; for (let i = 0; i < n; i++) { while (i) { d = d.toString(); switch (a.k) { case 1: { b = pred({ v: d }, p => true); } } const t1 = b.next(); d = anyf(t1); } [a] = [b.next()]; } }
`;
const returnedOnce = `declare function fetchPage<T>(cursor: T): T;
declare function pick<T>(f: (prev: T) => "keep" | "drop", init: T): T;
declare function freeze<T>(x: T): T;
export function run(ids: string[]) { let state = null; for (const id of ids) { if (state) continue; const page = fetchPage(state); state = [page]; state = freeze(pick(prev => "keep", state)); } return state; }
`;

// The errors are those of TypeScript 7.1 and 7.0.2: `b` has one TS2322 in each call, `p` has no TS7006, and `"keep"` has no TS2322.
test.concurrent("what a loop reports about the callbacks of a call that it resolves more than once", async () => {
  const programs = { assignedOnce, assignedOnceInEachCall, assignedOnceWithoutErrors, deferredCall, returnedOnce };
  const told = await Promise.all(Object.values(programs).map(check));
  expect(Object.fromEntries(Object.keys(programs).map((name, i) => [name, told[i]]))).toEqual({
    assignedOnce: { errors: ["(3,83) TS7022", "(3,120) TS2322"], exitCode: 1 },
    assignedOnceInEachCall: { errors: ["(3,83) TS7022", "(3,120) TS2322", "(3,144) TS2322"], exitCode: 1 },
    assignedOnceWithoutErrors: { errors: [], exitCode: 0 },
    deferredCall: {
      errors: ["(10,183) TS2339", "(10,198) TS2322", "(10,209) TS2353", "(10,239) TS7022", "(10,271) TS2322"],
      exitCode: 1,
    },
    returnedOnce: { errors: ["(4,107) TS7022"], exitCode: 1 },
  });
});

// The first check stays only where the next one could find nothing else. The return type of a first look that reported
// something is computed again, and TS1058 comes from there.
const reportedByFirstLook = `declare const c: boolean;
declare function gen<T>(x: T): T;
declare function both<T, V>(a: T, b: V): T | V;
declare function pred<T>(xs: T[], p: (v: T) => unknown): T[];
declare const bad: { then(a: number): void };
export function f0() { let b = true; let d = null; for (const x of [1, 2]) { if (c) { d; } d = gen(pred([d], async y => bad)); let t = both(d, b); d = { v: t }; } return b; }
`;
// Behind `!` or `satisfies` a callback is checked without a check mode, and its return type is computed apart from the loop.
const behindNonNull = `declare const c: boolean;
declare function gen<T>(x: T): T;
declare function cbz<T>(x: T, f: () => null): T;
export function f() { let d = null; while (c) { let cur: string[] | null = null; cur = d; const t = gen(d); d = [t]; d = cbz(d, (() => cur)!); } }
`;
const behindSatisfies = `declare const c: boolean;
declare function gen<T>(x: T): T;
declare function both<T, V>(a: T, b: V): V;
declare function cbn<T>(f: (x: T) => null, x: T): T;
export function f() { let d = null; while (c) { let cur: string[] | null = null; cur = d; const t = gen(d); d = [t]; d = gen(both(d, cbn((y => cur) satisfies (x: any) => unknown, d))); } }
`;
// A cycle without a loop: `"keep"` has no TS2322.
const withoutLoop = `declare function both<T, V>(a: T, b: V): V;
declare function lit<T>(x: T, f: (v: T) => "keep" | "drop"): T;
export function f() { return both(f(), lit(1, v => "keep")); }
`;
// `num2` fails on the first pass over the loop and chooses its signature on the next one, which checks `e()`.
const failedThenChosen = `declare function pick<T>(a: unknown, b: T): T;
declare function num2(x: number, y: unknown): number;
declare const anyv: any;
export function f() { let d = null; let e = null; for (const x of [1, 2]) { d; e; e = pick(num2(d, e()), anyv); d = pick(e, anyv); } }
`;

// The errors are those of TypeScript 7.1 and 7.0.2.
test.concurrent("what the first contextual check in a loop leaves to the next one", async () => {
  const programs = { reportedByFirstLook, behindNonNull, behindSatisfies, withoutLoop, failedThenChosen };
  const told = await Promise.all(Object.values(programs).map(check));
  expect(Object.fromEntries(Object.keys(programs).map((name, i) => [name, told[i]]))).toEqual({
    reportedByFirstLook: { errors: ["(6,110) TS1058", "(6,132) TS7022"], exitCode: 1 },
    behindNonNull: { errors: ["(4,97) TS7022", "(4,129) TS2345"], exitCode: 1 },
    behindSatisfies: { errors: ["(5,97) TS7022", "(5,144) TS2322"], exitCode: 1 },
    withoutLoop: { errors: ["(3,17) TS7023"], exitCode: 1 },
    failedThenChosen: { errors: ["(4,97) TS2345", "(4,100) TS2721"], exitCode: 1 },
  });
});

// Each loop leads to a call that is resolved where the loop isn't seen, after the callback in its arguments was checked
// for good from the types of the loop. TypeScript stores that resolution. One that comes later would find the callback
// checked and infer without it: an error goes missing, appears twice, or names another type.
const storedAroundFirstCheck: Record<string, [program: string, errors: string[]]> = {
  keptInPredicate: [
    `declare const c: boolean;
declare function both<T, V>(a: T, b: V): T | V;
declare function pred<T, S extends T>(xs: T[], p: (v: T) => v is S): S[];
export function f0() { let b = true; let d = []; for (const x of [1, 2]) { if (c) { d; } d = pred([d], y => b); let t = both(d, b); d = { v: t }; } return b; }
`,
    ["(4,104) TS2345", "(4,117) TS7022", "(4,139) TS2353"],
  ],
  methodOfLiteral: [
    `declare const c: boolean;
interface A { k: 1 } interface B { k: 2 }
declare const second: B;
declare function both<T, V>(a: T, b: V): T | V;
declare function cbo<T>(o: { m(x: T): T }, x: T): T;
export function f0() { let d = []; let b: A | B = second; while (c) { b = both(f0(), 1); d = [b, f2()]; } return d; }
export function f2() { let d = null; d = cbo({ m(y) { } }, d); return d; }
`,
    ["(6,17) TS7023", "(6,28) TS7034", "(6,114) TS7005", "(7,48) TS2322"],
  ],
  insideAnotherCallback: [
    `declare const c: boolean;
declare function cb2<T, U>(x: T, f: (x: T) => U): U;
declare function pred<T, S extends T>(xs: T[], p: (v: T) => v is S): S[];
export function f0() { let b = null; do { b; while (c) { const t2 = pred([b], function () { }); b = cb2(f0(), y => pred([], y => t2)); } } while (c); return b; }
`,
    ["(4,17) TS7023", "(4,64) TS7022", "(4,79) TS2345", "(4,111) TS7024", "(4,125) TS2345"],
  ],
  insideAnotherCallbackWithBlock: [
    `declare const c: boolean;
declare function cb2<T, U>(x: T, f: (x: T) => U): U;
declare function pred<T, S extends T>(xs: T[], p: (v: T) => v is S): S[];
export function f0() { let b = null; while (c) { b; const t2 = pred([b], function () { }); b = cb2(f0(), y => pred([], y => { return t2 })); } return b; }
`,
    ["(4,17) TS7023", "(4,59) TS7022", "(4,74) TS2345", "(4,106) TS7024", "(4,120) TS2345"],
  ],
  // The return type of `z => t` is asked for while its first check looks at what it returns: the answer is the one that stays.
  returnedWithin: [
    `declare const c: boolean;
declare function cb2<T, U>(x: T, f: (x: T) => U): U;
declare function gen<T>(x: T): T;
declare function pred<T, S extends T>(xs: T[], p: (v: T) => v is S): S[];
export function f0() { let b = null; while (c) { b; const t = gen([b]); b = cb2(f0(), y => pred([], z => t)); } return b; }
`,
    ["(5,17) TS7023", "(5,59) TS7022", "(5,87) TS7024", "(5,101) TS2345"],
  ],
  inAnotherFunction: [
    `declare const c: boolean;
declare function gen<T>(x: T): T;
declare function wrap<T>(f: (x: T) => T): T;
export function f0() { let d = []; while (c) { d; const t = gen(d); d = [t]; while (c) { d = g(); } } return d; }
function g() { return wrap(p => [p]); }
`,
    ["(4,57) TS7022", "(4,90) TS2322"],
  ],
  behindNonNullFails: [
    `declare const c: boolean;
declare function both<T, V>(a: T, b: V): T | V;
declare function cbe<T>(f: (x: T) => void, x: T, k: T extends object | null ? 1 : 2): T;
export function f0() { let b = 0; let d = null; for (const x of [1, 2]) { if (c) { d; } d = both(d, cbe((y => null)!, d, 1)); let t = both(d, b); d = { v: t }; } return b; }
`,
    ["(4,122) TS2345", "(4,131) TS7022"],
  ],
  behindNonNullChooses: [
    `declare const c: boolean;
declare function both<T, V>(a: T, b: V): T | V;
declare function cbe<T>(f: (x: T) => void, x: T, k: T extends object | null ? 1 : 2): T;
export function f0() { let b = 0; let d = null; for (const x of [1, 2]) { if (c) { d; } d = both(d, cbe((y => null)!, d, 2)); let t = both(d, b); d = { v: t }; } return b; }
`,
    ["(4,131) TS7022"],
  ],
  inDefaultOfParameter: [
    `declare function gen<T>(x: T): T;
declare function cb<T>(f: (x: T) => T, x: T): T;
declare function arr<T>(x: unknown[], f: (a: T) => T): T;
export function f0() { let d = null; for (const x of [1, 2]) { const t = gen(d); d = [t]; d = cb((y, z = arr(d, ({ a }) => a)) => z, d); } return d; }
`,
    ["(4,28) TS7034", "(4,70) TS7022", "(4,110) TS7005", "(4,113) TS2345", "(4,131) TS2322"],
  ],
  inSwitch: [
    `declare function gen<T>(x: T): T;
declare function arr<T>(x: unknown[], f: (a: T) => T): T;
export function f0() { let d = null; for (const x of [1, 2]) { const t = gen(d); d = [t]; switch (arr([], ({ a }) => a)) { case 1: d = gen(d); } } return d; }
`,
    ["(3,70) TS7022", "(3,107) TS2345"],
  ],
};

// While a loop is seen, TypeScript stores no signature and no type of an expression. So the check of the statement
// resolves the call again, from the types that the loop has in the end. A call that failed in the loop is deferred, and
// what its other arguments report from the types of the loop stays reported.
const resolvedAgainByStatement: Record<string, [program: string, errors: string[]]> = {
  acceptedProperty: [
    `declare const c: boolean;
declare const anyv: any;
declare function cbo<T>(o: { m(x: T): T }, x: T): T;
export function f0() { let r: number | undefined = 1; const e: string = "s"; while (c) { r; r = cbo({ m: p => anyv }, e); } return r; }
`,
    [],
  ],
  acceptedAfterContinue: [
    `declare const c: boolean;
interface Handler<T> { handle(x: T): T }
declare function run<T>(h: Handler<T>, x: T): T;
export function f0() { let r: number | undefined = 1; const e: string = "s"; while (c) { if (r) continue; r = run({ handle: p => JSON.parse(p) }, e); } return r; }
`,
    [],
  ],
  returnedFunction: [
    `declare function cbo<T>(o: { m(x: T): T }, x: T): T;
export function f0() { let d: ((q: number) => null) | null | string = "s"; let e = null; for (const x of [1, 2]) { d; d = cbo({ m: p0 => (q: number) => p0 }, e); if (d) d(1); } return d; }
`,
    ["(2,138) TS2322"],
  ],
  afterFailedCall: [
    `declare const c: boolean;
declare const anyf: any;
declare function gen<T>(x: T): T;
declare function cb<T>(f: (x: T) => T, x: T): T;
declare function need<T extends { k: number }>(x: T): T;
declare const dd: { v: string };
export function f0() { let d: string | number = 1; let b = true; while (c) { d = gen(d); d = anyf(b); [d] = [need({ v: anyf })]; if (c) { [b] = [cb(y => ({ v: anyf }), d === 1 ? dd : dd).v]; } } return d; }
`,
    ["(7,104) TS2322", "(7,117) TS2353"],
  ],
  // `r` asks for what `f0` returns before the loop is checked, and `num3` fails there. `e` is `undefined` only then.
  askedForBeforeItsLoop: [
    `export const r = f0();
declare const anyv: any;
declare function gen<T>(x: T): T;
declare function pick<T>(a: unknown, b: T): T;
declare function num3(x: unknown, y: number, z: unknown): number;
export function f0() { let d = []; let e; for (const x of [1, 2]) { const t9 = gen(d); d = [t9]; e = pick(num3(e(1), t9, e()), anyv); } return e; }
`,
    ["(6,75) TS7022", "(6,112) TS2722", "(6,122) TS2722"],
  ],
};

// Two programs that main checks as TypeScript does. They stay so.
const checkedAgain: Record<string, [program: string, errors: string[]]> = {
  // A cycle without a loop, with callbacks inside a callback: TS2345 is reported once.
  cycleWithoutLoop: [
    `declare function two<T>(f: (x: T) => T, g: (x: T) => T): T;
declare function take(x: number): number;
export function f1() { return take({ v: f1(), f: v => two(v => () => v, v => () => v) }); }
`,
    ["(3,17) TS7023", "(3,36) TS2345", "(3,50) TS7006"],
  ],
  // `y` is first checked while the function that is called at once has no signature. `cb` checks it again: `y` is `any`.
  readAnySignature: [
    `declare const n: number;
declare function gen<T>(x: T): T;
declare function cb<T>(f: (x: T) => T, x: T): T;
export function f0() { let d = null; for (let i = 0; i < n; i++) { d = gen(((p) => p)(cb(y => { y.foo; const k: never = y; return y; }, d))); } }
`,
    ["(4,110) TS2322"],
  ],
};

// The errors are those of TypeScript 7.1: it accepts the first two programs of the second table.
test.concurrent.each(
  [storedAroundFirstCheck, resolvedAgainByStatement, checkedAgain].flatMap(programs => Object.entries(programs)),
)("what stays of a call with a callback that a loop has resolved: %s", async (_, [program, errors]) => {
  expect(await check(program)).toEqual({ errors, exitCode: errors.length ? 1 : 0 });
});

// a.ts comes first and asks for what the function returns, so its check resolves the calls in the loop. The check of
// b.ts finds no type of an expression around them and resolves them itself: `cbk` fails there too, and `p` has the type
// of the first check. The last resolution of `num2` chose its signature, so `e()` is checked. `num3` fails only in the
// check of a.ts, which reports what `e(1)` and `e()` are there.
const calledByAnotherFile = (callback: string) => `import "./a";
interface A { k: 1; next(): B }
interface B { k: 2; next(): C }
interface C { k: 3; next(): A }
declare const n: number;
declare const c: boolean;
declare const first: A;
declare const anyf: any;
declare function cbk<T>(x: T, f: (x: T) => T): T;
export function f() { let a: string | number = 1; let b: A | B | C = first; let d: string | number = 1; for (let i = 0; i < n; i++) { d = d.toString(); if (c) { b = cbk({ v: b }, ${callback}); } const t1 = b.next().next(); a = anyf(t1); a = b.next(); } return [a, b, d] as const; }
`;
const chosenInAnotherFile = `import "./a";
declare function pick<T>(a: unknown, b: T): T;
declare function num2(x: number, y: unknown): number;
declare const anyv: any;
export function f() { let d = null; let e = null; for (const x of [1, 2]) { d; e; e = pick(num2(d, e()), anyv); d = pick(e, anyv); } return [d, e] as const; }
`;
const failedOnlyInAnotherFile = `import "./a";
declare const anyv: any;
declare function gen<T>(x: T): T;
declare function pick<T>(a: unknown, b: T): T;
declare function num3(x: unknown, y: number, z: unknown): number;
export function f() { let d = []; let e; for (const x of [1, 2]) { const t9 = gen(d); d = [t9]; e = pick(num3(e(1), t9, e()), anyv); } return e; }
`;

// The errors are those of TypeScript 7.1. `skipLibCheck` gives each file a task of its own.
test.concurrent.each([
  [[], true],
  [["--threads=1"], true],
  [[], false],
  [["--threads=1"], false],
])("what the check of another file leaves of a call in a loop %j, skipLibCheck %j", async (args, skipLibCheck) => {
  const checkB = async (program: string) => {
    using dir = tempDir("check-reports-of-loops-around-cycles", {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { ...JSON.parse(tsconfig).compilerOptions, skipLibCheck },
        files: ["b.ts"],
      }),
      "a.ts": `import { f } from "./b";\nexport const r = f();\n`,
      "b.ts": program,
    });
    const { stdout, stderr, exitCode } = await run([bunExe(), "check", "--no-pretty", ...args], String(dir), {
      ...bunEnv,
      NO_COLOR: "1",
    });
    const told = (stdout + stderr).matchAll(
      /^b\.ts(\(\d+,\d+\)): error (TS\d+): (?:Type '(.*?)' is not assignable)?/gm,
    );
    return { errors: [...told].map(([, at, code, type]) => `${at} ${code}${type ? " " + type : ""}`), exitCode };
  };
  const programs = {
    deferred: calledByAnotherFile("p => true"),
    readByItsCallback: calledByAnotherFile("p => { const q: never = p; return true; }"),
    chosen: chosenInAnotherFile,
    failedOnlyThere: failedOnlyInAnotherFile,
  };
  const told = await Promise.all(Object.values(programs).map(checkB));
  expect(Object.fromEntries(Object.keys(programs).map((name, i) => [name, told[i]]))).toEqual({
    deferred: {
      errors: [
        "(10,162) TS2322 { v: A | B | C; }",
        "(10,172) TS2322 A | B | C",
        "(10,185) TS2322 boolean",
        "(10,236) TS2322 A | B | C",
      ],
      exitCode: 1,
    },
    readByItsCallback: {
      errors: [
        "(10,162) TS2322 { v: A | B | C; }",
        "(10,172) TS2322 A | B | C",
        "(10,180) TS2345",
        "(10,193) TS2322 { v: A; }",
        "(10,268) TS2322 A | B | C",
      ],
      exitCode: 1,
    },
    chosen: { errors: ["(5,97) TS2345", "(5,100) TS2721"], exitCode: 1 },
    failedOnlyThere: { errors: ["(6,74) TS7022", "(6,111) TS2722", "(6,121) TS2722"], exitCode: 1 },
  });
});
