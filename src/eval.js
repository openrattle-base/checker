// Interpreter for the OpenRattle playground subset.
//
// Code runs with Rust's debug-build rules: fixed-width integers, and overflow or division by zero
// panics. Contracts (`requires`, `ensures`, `invariant`) are evaluated over unbounded mathematical
// integers, the way a Rattle contract talks about numbers rather than machine words.

import { INT_TYPES } from './parse.js';

export class Panic extends Error {}
export class OutOfFuel extends Error {}
export class CheckError extends Error {}
export class Violation extends Error {
  constructor(kind, message, line) {
    super(message);
    this.kind = kind;
    this.line = line;
  }
}
class ReturnSignal {
  constructor(value) { this.value = value; }
}

const UNIT = Object.freeze({ k: 'unit' });
const bool = (v) => ({ k: 'bool', v });
const SPEC = 'ℤ';

export function formatValue(val) {
  if (val.k === 'unit') return '()';
  return String(val.v);
}

class Scope {
  constructor(parent = null) { this.vars = new Map(); this.parent = parent; }
  find(name) {
    for (let s = this; s; s = s.parent) if (s.vars.has(name)) return s.vars.get(name);
    return null;
  }
}

export class Interpreter {
  constructor(program, { fuel = 200000, maxDepth = 150 } = {}) {
    this.fns = new Map(program.fns.map((f) => [f.name, f]));
    this.fuelPerRun = fuel;
    this.maxDepth = maxDepth;
    this.fuel = fuel;
    this.depth = 0;
  }

  resetFuel() { this.fuel = this.fuelPerRun; this.depth = 0; }

  tick() {
    if (--this.fuel < 0) throw new OutOfFuel('step budget exhausted');
  }

  int(v, ty, line) {
    if (ty && ty !== SPEC) {
      const [lo, hi] = INT_TYPES[ty];
      if (v < lo || v > hi) throw new Panic(`arithmetic overflow in ${ty} (line ${line})`);
    }
    return { k: 'int', v, ty };
  }

  // Make a value fit a declared type: an untyped literal adopts it, anything else must match.
  coerce(val, ty, what, line) {
    if (ty === 'unit') {
      if (val.k !== 'unit') throw new CheckError(`${what} expects (), found a value (line ${line})`);
      return val;
    }
    if (ty === 'bool') {
      if (val.k !== 'bool') throw new CheckError(`${what} expects bool (line ${line})`);
      return val;
    }
    if (val.k !== 'int') throw new CheckError(`${what} expects ${ty} (line ${line})`);
    if (val.ty === null || val.ty === SPEC) {
      const [lo, hi] = INT_TYPES[ty];
      if (val.v < lo || val.v > hi) {
        if (val.ty === SPEC) throw new Panic(`value ${val.v} does not fit ${ty} (line ${line})`);
        throw new CheckError(`literal ${val.v} is out of range for ${ty} (line ${line})`);
      }
      return { k: 'int', v: val.v, ty };
    }
    if (val.ty !== ty) throw new CheckError(`${what} expects ${ty}, found ${val.ty} (line ${line})`);
    return val;
  }

  unify(a, b, spec, line) {
    if (spec) return SPEC;
    if (a.ty === b.ty) return a.ty;
    if (a.ty === null) { this.coerce(a, b.ty, 'operand', line); return b.ty; }
    if (b.ty === null) { this.coerce(b, a.ty, 'operand', line); return a.ty; }
    throw new CheckError(`mismatched types ${a.ty} and ${b.ty} (line ${line}); add a cast with 'as'`);
  }

  expectInt(val, line) {
    if (val.k !== 'int') throw new CheckError(`expected an integer (line ${line})`);
    return val;
  }

  expectBool(val, line) {
    if (val.k !== 'bool') throw new CheckError(`expected a bool (line ${line})`);
    return val.v;
  }

  eval(node, scope, spec) {
    this.tick();
    switch (node.type) {
      case 'num':
        if (node.suffix && !spec) return this.int(node.v, node.suffix, node.line);
        return { k: 'int', v: node.v, ty: spec ? SPEC : null };
      case 'bool':
        return bool(node.v);
      case 'var': {
        const slot = scope.find(node.name);
        if (!slot) throw new CheckError(`unknown name '${node.name}' (line ${node.line})`);
        const val = slot.val;
        return spec && val.k === 'int' ? { k: 'int', v: val.v, ty: SPEC } : val;
      }
      case 'unary': {
        const v = this.eval(node.e, scope, spec);
        if (node.op === '!') return bool(!this.expectBool(v, node.line));
        this.expectInt(v, node.line);
        return this.int(-v.v, v.ty, node.line);
      }
      case 'bin':
        return this.evalBinary(node, scope, spec);
      case 'cast': {
        const v = this.eval(node.e, scope, spec);
        if (node.ty === 'bool' || node.ty === 'unit') throw new CheckError(`cannot cast to ${node.ty} (line ${node.line})`);
        const raw = v.k === 'bool' ? (v.v ? 1n : 0n) : this.expectInt(v, node.line).v;
        if (spec) return { k: 'int', v: raw, ty: SPEC };
        const bits = BigInt(INT_TYPES[node.ty][1].toString(2).length + (INT_TYPES[node.ty][0] < 0n ? 1 : 0));
        const wrapped = INT_TYPES[node.ty][0] < 0n ? BigInt.asIntN(Number(bits), raw) : BigInt.asUintN(Number(bits), raw);
        return { k: 'int', v: wrapped, ty: node.ty };
      }
      case 'call':
        return this.evalCall(node, scope, spec);
      case 'if': {
        const cond = this.expectBool(this.eval(node.cond, scope, spec), node.line);
        if (cond) return this.evalBlock(node.then, scope, spec);
        if (!node.els) return UNIT;
        return node.els.type === 'if' ? this.eval(node.els, scope, spec) : this.evalBlock(node.els, scope, spec);
      }
      case 'block':
        return this.evalBlock(node, scope, spec);
      default:
        throw new CheckError(`cannot evaluate '${node.type}'`);
    }
  }

  evalBinary(node, scope, spec) {
    const { op, line } = node;
    if (op === '&&' || op === '||' || op === '==>') {
      const l = this.expectBool(this.eval(node.l, scope, spec), line);
      if (op === '&&' && !l) return bool(false);
      if (op === '||' && l) return bool(true);
      if (op === '==>' && !l) return bool(true);
      return bool(this.expectBool(this.eval(node.r, scope, spec), line));
    }
    const l = this.eval(node.l, scope, spec);
    const r = this.eval(node.r, scope, spec);
    if (op === '==' || op === '!=') {
      if (l.k !== r.k) throw new CheckError(`cannot compare ${l.k} with ${r.k} (line ${line})`);
      if (l.k === 'int') this.unify(l, r, spec, line);
      const eq = l.k === 'unit' ? true : l.v === r.v;
      return bool(op === '==' ? eq : !eq);
    }
    this.expectInt(l, line);
    this.expectInt(r, line);
    const ty = this.unify(l, r, spec, line);
    switch (op) {
      case '<': return bool(l.v < r.v);
      case '<=': return bool(l.v <= r.v);
      case '>': return bool(l.v > r.v);
      case '>=': return bool(l.v >= r.v);
      case '+': return this.int(l.v + r.v, ty, line);
      case '-': return this.int(l.v - r.v, ty, line);
      case '*': return this.int(l.v * r.v, ty, line);
      case '/':
      case '%':
        if (r.v === 0n) throw new Panic(`${op === '/' ? 'division' : 'remainder'} by zero (line ${line})`);
        return this.int(op === '/' ? l.v / r.v : l.v % r.v, ty, line);
      default:
        throw new CheckError(`unknown operator '${op}'`);
    }
  }

  evalCall(node, scope, spec) {
    const args = node.args.map((a) => this.eval(a, scope, spec));
    const builtin = { min: 2, max: 2, abs: 1 }[node.name];
    if (builtin && !this.fns.has(node.name)) {
      if (args.length !== builtin) throw new CheckError(`${node.name} takes ${builtin} argument(s) (line ${node.line})`);
      args.forEach((a) => this.expectInt(a, node.line));
      if (node.name === 'abs') return this.int(args[0].v < 0n ? -args[0].v : args[0].v, args[0].ty, node.line);
      const ty = this.unify(args[0], args[1], spec, node.line);
      const pick = node.name === 'min' ? (args[0].v <= args[1].v ? args[0] : args[1]) : (args[0].v >= args[1].v ? args[0] : args[1]);
      return { k: 'int', v: pick.v, ty };
    }
    const fn = this.fns.get(node.name);
    if (!fn) throw new CheckError(`unknown function '${node.name}' (line ${node.line})`);
    const result = this.call(fn, args, { checkRequires: true, line: node.line });
    return spec && result.k === 'int' ? { k: 'int', v: result.v, ty: SPEC } : result;
  }

  bindParams(fn, args, line) {
    if (args.length !== fn.params.length) {
      throw new CheckError(`${fn.name} takes ${fn.params.length} argument(s), got ${args.length} (line ${line})`);
    }
    const scope = new Scope();
    fn.params.forEach((p, i) => {
      scope.vars.set(p.name, { val: this.coerce(args[i], p.ty, `parameter '${p.name}' of ${fn.name}`, line), mut: p.mut });
    });
    return scope;
  }

  // Run a function body. With checkRequires, a caller that does not establish the callee's
  // `requires` is a violation, as in Rattle where each verified caller must prove it.
  call(fn, args, { checkRequires = false, line = fn.line } = {}) {
    if (++this.depth > this.maxDepth) throw new OutOfFuel('call depth budget exhausted');
    try {
      const scope = this.bindParams(fn, args, line);
      if (checkRequires) {
        for (const clause of fn.requires) {
          if (!this.expectBool(this.eval(clause.expr, scope, true), clause.line)) {
            const label = clause.name ? ` '${clause.name}'` : '';
            throw new Violation('call-requires', `call to ${fn.name} on line ${line} does not establish its requires${label}`, line);
          }
        }
      }
      let value;
      try {
        value = this.evalBlock(fn.body, scope, false);
      } catch (e) {
        if (!(e instanceof ReturnSignal)) throw e;
        value = e.value;
      }
      return this.coerce(value, fn.ret, `return value of ${fn.name}`, fn.line);
    } finally {
      this.depth--;
    }
  }

  evalBlock(block, parent, spec) {
    const scope = new Scope(parent);
    for (const stmt of block.stmts) this.exec(stmt, scope, spec);
    return block.tail ? this.eval(block.tail, scope, spec) : UNIT;
  }

  exec(stmt, scope, spec) {
    this.tick();
    switch (stmt.type) {
      case 'let': {
        let val = this.eval(stmt.init, scope, spec);
        if (stmt.ty) val = this.coerce(val, stmt.ty, `let ${stmt.name}`, stmt.line);
        else if (val.k === 'int' && val.ty === null) val = this.coerce(val, 'i32', `let ${stmt.name}`, stmt.line);
        scope.vars.set(stmt.name, { val, mut: stmt.mut });
        return;
      }
      case 'assign': {
        const slot = scope.find(stmt.name);
        if (!slot) throw new CheckError(`unknown name '${stmt.name}' (line ${stmt.line})`);
        if (!slot.mut) throw new CheckError(`'${stmt.name}' is not declared 'mut' (line ${stmt.line})`);
        let val;
        if (stmt.op === '=') {
          val = this.eval(stmt.value, scope, spec);
        } else {
          const synthetic = { type: 'bin', op: stmt.op[0], l: { type: 'var', name: stmt.name, line: stmt.line }, r: stmt.value, line: stmt.line };
          val = this.evalBinary(synthetic, scope, spec);
        }
        if (slot.val.k === 'int') val = this.coerce(val, slot.val.ty, `assignment to ${stmt.name}`, stmt.line);
        else if (val.k !== slot.val.k) throw new CheckError(`assignment changes the type of '${stmt.name}' (line ${stmt.line})`);
        slot.val = val;
        return;
      }
      case 'while': {
        for (;;) {
          this.tick();
          for (const inv of stmt.invariants) {
            if (!this.expectBool(this.eval(inv.expr, scope, true), inv.line)) {
              const label = inv.name ? ` '${inv.name}'` : '';
              throw new Violation('invariant', `loop invariant${label} on line ${inv.line} does not hold`, inv.line);
            }
          }
          if (!this.expectBool(this.eval(stmt.cond, scope, spec), stmt.line)) return;
          this.evalBlock(stmt.body, scope, spec);
        }
      }
      case 'return':
        throw new ReturnSignal(stmt.value ? this.eval(stmt.value, scope, spec) : UNIT);
      case 'expr':
        this.eval(stmt.expr, scope, spec);
        return;
      default:
        throw new CheckError(`cannot execute '${stmt.type}'`);
    }
  }

  holds(fn, clause, args, result) {
    const scope = this.bindParams(fn, args, clause.line);
    if (result !== undefined && result.k !== 'unit') scope.vars.set('result', { val: result, mut: false });
    return this.expectBool(this.eval(clause.expr, scope, true), clause.line);
  }
}
