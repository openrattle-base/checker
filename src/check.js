// The L0 bounded checker: run each function on many inputs that meet its `requires` and look for
// one that breaks an `ensures`, an invariant, a callee's `requires`, or (for #[total] and
// #[never_panics]) panics. Finding nothing is evidence, not a proof, unless the whole input space
// was enumerated.

import { parse, collectConstants, INT_TYPES, SyntaxError_ } from './parse.js';
import { Interpreter, Panic, OutOfFuel, CheckError, Violation, formatValue } from './eval.js';

export const DEFAULTS = Object.freeze({ cases: 2000, exhaustiveLimit: 65536, fuel: 200000, seed: 0x0badc0de });

// mulberry32: a small seeded generator, so that a receipt can be reproduced bit for bit.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

function domainSize(ty) {
  if (ty === 'bool') return 2n;
  const [lo, hi] = INT_TYPES[ty];
  return hi - lo + 1n;
}

function boundaryValues(ty, constants) {
  if (ty === 'bool') return [false, true];
  const [lo, hi] = INT_TYPES[ty];
  const picks = [lo, lo + 1n, hi - 1n, hi, 0n, 1n, 2n, -1n, -2n, hi / 2n, lo / 2n];
  for (const c of constants) picks.push(c - 1n, c, c + 1n, -c);
  const seen = new Set();
  const out = [];
  for (const v of picks) {
    if (v < lo || v > hi || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

function randomValue(ty, next, boundaries) {
  if (ty === 'bool') return (next() & 1) === 1;
  const [lo, hi] = INT_TYPES[ty];
  const roll = next() % 4;
  if (roll === 0) return boundaries[next() % boundaries.length];
  if (roll === 1 || roll === 2) {
    const small = BigInt(next() % 65) - (lo < 0n ? 32n : 0n);
    if (small >= lo && small <= hi) return small;
  }
  const wide = (BigInt(next()) << 32n) | BigInt(next());
  return lo + (wide % (hi - lo + 1n));
}

function toValue(raw, ty) {
  return ty === 'bool' ? { k: 'bool', v: raw } : { k: 'int', v: raw, ty };
}

function* exhaustive(params) {
  const ranges = params.map((p) => (p.ty === 'bool' ? [0n, 1n] : INT_TYPES[p.ty]));
  const current = ranges.map(([lo]) => lo);
  for (;;) {
    yield current.map((v, i) => (params[i].ty === 'bool' ? v === 1n : v));
    let i = current.length - 1;
    while (i >= 0 && current[i] === ranges[i][1]) { current[i] = ranges[i][0]; i--; }
    if (i < 0) return;
    current[i]++;
  }
}

function* sampled(params, constants, next, budget) {
  const bounds = params.map((p) => boundaryValues(p.ty, constants));
  const product = bounds.reduce((n, b) => n * b.length, 1);
  if (params.length > 0 && product <= budget) {
    const idx = bounds.map(() => 0);
    for (;;) {
      yield idx.map((k, i) => bounds[i][k]);
      let i = idx.length - 1;
      while (i >= 0 && idx[i] === bounds[i].length - 1) { idx[i] = 0; i--; }
      if (i < 0) break;
      idx[i]++;
    }
  }
  for (;;) yield params.map((p, i) => randomValue(p.ty, next, bounds[i]));
}

function describeInputs(fn, raw) {
  const out = {};
  fn.params.forEach((p, i) => { out[p.name] = String(raw[i]); });
  return out;
}

function checkFunction(fn, interp, opts, crateAttrs) {
  const attrs = new Set([...crateAttrs, ...fn.attrs]);
  if (attrs.has('partial')) attrs.delete('total');
  const mustNotPanic = attrs.has('total') || attrs.has('never_panics');
  const mustTerminate = attrs.has('total');
  const constants = collectConstants(fn);
  const space = fn.params.reduce((n, p) => n * domainSize(p.ty), 1n);
  const isExhaustive = space <= BigInt(opts.exhaustiveLimit);
  const next = rng(opts.seed ^ hashName(fn.name));
  const inputs = isExhaustive ? exhaustive(fn.params) : sampled(fn.params, constants, next, Math.floor(opts.cases / 2));
  const target = isExhaustive ? Number(space) : opts.cases;
  const maxAttempts = isExhaustive ? Number(space) : opts.cases * 25;

  const report = {
    name: fn.name,
    line: fn.line,
    verdict: 'pass',
    mode: isExhaustive ? 'exhaustive' : 'sampled',
    cases: 0,
    rejected: 0,
    panics: 0,
    diverged: 0,
    obligations: fn.ensures.length + (mustNotPanic ? 1 : 0) + (mustTerminate ? 1 : 0),
  };
  const failWith = (raw, kind, message, extra = {}) => {
    report.verdict = 'fail';
    report.counterexample = { inputs: describeInputs(fn, raw), kind, message, ...extra };
    return report;
  };

  let attempts = 0;
  for (const raw of inputs) {
    if (attempts++ >= maxAttempts || report.cases >= target) break;
    const args = raw.map((v, i) => toValue(v, fn.params[i].ty));
    interp.resetFuel();
    try {
      if (!fn.requires.every((clause) => interp.holds(fn, clause, args))) { report.rejected++; continue; }
    } catch (e) {
      if (e instanceof Panic) return failWith(raw, 'requires-undefined', `a requires clause is undefined here: ${e.message}`);
      throw e;
    }
    report.cases++;
    let result;
    try {
      result = interp.call(fn, args);
    } catch (e) {
      if (e instanceof Panic) {
        if (mustNotPanic) return failWith(raw, 'panic', `panics: ${e.message}`);
        report.panics++;
        continue;
      }
      if (e instanceof OutOfFuel) {
        if (mustTerminate) return failWith(raw, 'fuel', `did not finish within ${opts.fuel} steps (possible non-termination)`);
        report.diverged++;
        continue;
      }
      if (e instanceof Violation) return failWith(raw, e.kind, e.message);
      throw e;
    }
    for (const clause of fn.ensures) {
      interp.resetFuel();
      let ok;
      try {
        ok = interp.holds(fn, clause, args, result);
      } catch (e) {
        if (e instanceof Panic) return failWith(raw, 'ensures-undefined', `an ensures clause is undefined here: ${e.message}`, { result: formatValue(result) });
        throw e;
      }
      if (!ok) {
        const label = clause.name ? ` '${clause.name}'` : '';
        return failWith(raw, 'ensures', `ensures${label} on line ${clause.line} is false`, { result: formatValue(result), clause: clause.name });
      }
    }
  }
  if (report.cases === 0) {
    report.verdict = 'inconclusive';
    report.note = 'no generated input satisfied the requires clauses';
  }
  return report;
}

function hashName(name) {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Check a source text. Never throws for bad input: syntax and type errors come back as
 * `{ verdict: 'error', error }`.
 */
export function check(source, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  opts.seed = Number(opts.seed) >>> 0;
  const params = { cases: opts.cases, exhaustiveLimit: opts.exhaustiveLimit, fuel: opts.fuel, seed: opts.seed };
  let program;
  try {
    program = parse(source);
  } catch (e) {
    if (e instanceof SyntaxError_) return { verdict: 'error', error: { kind: 'syntax', message: e.message, line: e.line }, functions: [], params };
    throw e;
  }
  if (program.fns.length === 0) {
    return { verdict: 'error', error: { kind: 'empty', message: 'the source defines no function' }, functions: [], params };
  }
  const interp = new Interpreter(program, { fuel: opts.fuel });
  const functions = [];
  try {
    for (const fn of program.fns) functions.push(checkFunction(fn, interp, opts, program.crateAttrs));
  } catch (e) {
    if (e instanceof CheckError || e instanceof RangeError) {
      return { verdict: 'error', error: { kind: 'type', message: e.message }, functions, params };
    }
    throw e;
  }
  const verdict = functions.some((f) => f.verdict === 'fail') ? 'fail'
    : functions.some((f) => f.verdict === 'inconclusive') ? 'inconclusive'
    : 'pass';
  return { verdict, functions, params };
}

/** The functions a source defines, with what a caller needs to try them: parameters, types, contract names. */
export function signatures(source) {
  let program;
  try { program = parse(source); } catch (e) { if (e instanceof SyntaxError_) return []; throw e; }
  return program.fns.map((fn) => ({
    name: fn.name,
    params: fn.params.map((p) => ({ name: p.name, ty: p.ty, range: p.ty === 'bool' ? null : INT_TYPES[p.ty].map(String) })),
    ret: fn.ret,
    requires: fn.requires.map((c) => ({ name: c.name || null, line: c.line })),
    ensures: fn.ensures.map((c) => ({ name: c.name || null, line: c.line })),
  }));
}

/**
 * Run one function on one set of inputs and say what happened to each contract.
 * `inputs` maps parameter names to decimal strings (or booleans). Returns
 * `{ status, result?, message?, requires: [{name, line, ok}], ensures: [{name, line, ok}] }` where status is
 * 'ok' | 'rejected' (a requires is false) | 'panic' | 'fuel' | 'violation' | 'error'.
 */
export function tryCall(source, fnName, inputs, options = {}) {
  const fuel = options.fuel ?? DEFAULTS.fuel;
  const bad = (message) => ({ status: 'error', message, requires: [], ensures: [] });
  let program;
  try { program = parse(source); } catch (e) { if (e instanceof SyntaxError_) return bad(e.message); throw e; }
  const fn = program.fns.find((f) => f.name === fnName);
  if (!fn) return bad(`no function named ${fnName}`);
  const args = [];
  for (const p of fn.params) {
    const raw = inputs?.[p.name];
    if (p.ty === 'bool') { args.push(toValue(raw === true || raw === 'true', 'bool')); continue; }
    let v;
    try { v = BigInt(String(raw ?? '').trim().replace(/_/g, '')); } catch { return bad(`${p.name} needs a whole number`); }
    if (String(raw ?? '').trim() === '') return bad(`${p.name} needs a whole number`);
    const [lo, hi] = INT_TYPES[p.ty];
    if (v < lo || v > hi) return bad(`${p.name} is a ${p.ty}: it must be between ${lo} and ${hi}`);
    args.push(toValue(v, p.ty));
  }
  const interp = new Interpreter(program, { fuel });
  const out = { status: 'ok', requires: [], ensures: [] };
  try {
    for (const clause of fn.requires) {
      interp.resetFuel();
      out.requires.push({ name: clause.name || null, line: clause.line, ok: interp.holds(fn, clause, args) });
    }
    if (out.requires.some((r) => !r.ok)) { out.status = 'rejected'; return out; }
    interp.resetFuel();
    const result = interp.call(fn, args);
    out.result = formatValue(result);
    for (const clause of fn.ensures) {
      interp.resetFuel();
      out.ensures.push({ name: clause.name || null, line: clause.line, ok: interp.holds(fn, clause, args, result) });
    }
  } catch (e) {
    if (e instanceof Panic) { out.status = 'panic'; out.message = e.message; }
    else if (e instanceof OutOfFuel) { out.status = 'fuel'; out.message = `did not finish within ${fuel} steps`; }
    else if (e instanceof Violation) { out.status = 'violation'; out.message = e.message; }
    else if (e instanceof CheckError || e instanceof RangeError) { out.status = 'error'; out.message = e.message; }
    else throw e;
  }
  return out;
}
