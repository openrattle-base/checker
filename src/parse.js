// Lexer and parser for the OpenRattle playground subset.
//
// The subset borrows the surface look of Rattle's contracts (`requires { .. }`, `ensures { .. }`,
// `#[total]`, `result`) for integer and boolean functions. It is NOT the Rattle language: real
// Rattle contracts are AnTT terms and are proved, not tested. See docs/SUBSET.md.

export class SyntaxError_ extends Error {
  constructor(message, line, col) {
    super(`${message} (line ${line}, column ${col})`);
    this.name = 'SyntaxError';
    this.line = line;
    this.col = col;
  }
}

export const INT_TYPES = {
  u8: [0n, 2n ** 8n - 1n],
  u16: [0n, 2n ** 16n - 1n],
  u32: [0n, 2n ** 32n - 1n],
  u64: [0n, 2n ** 64n - 1n],
  usize: [0n, 2n ** 64n - 1n],
  i8: [-(2n ** 7n), 2n ** 7n - 1n],
  i16: [-(2n ** 15n), 2n ** 15n - 1n],
  i32: [-(2n ** 31n), 2n ** 31n - 1n],
  i64: [-(2n ** 63n), 2n ** 63n - 1n],
  isize: [-(2n ** 63n), 2n ** 63n - 1n],
};

const KEYWORDS = new Set([
  'fn', 'pub', 'let', 'mut', 'if', 'else', 'while', 'return', 'true', 'false',
  'requires', 'ensures', 'invariant', 'as',
]);

// Unicode spellings that Rattle contracts use, mapped to the ASCII operators of the subset.
const UNICODE_OPS = { '≡': '==', '≢': '!=', '≠': '!=', '≤': '<=', '≥': '>=', '∧': '&&', '∨': '||', '→': '==>', '¬': '!' };

const PUNCT = [
  '==>', '->', '==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '%=',
  '+', '-', '*', '/', '%', '<', '>', '!', '=', '(', ')', '{', '}', '[', ']', ',', ':', ';', '#',
];

export function tokenize(src) {
  const toks = [];
  let i = 0, line = 1, col = 1;
  const adv = (n) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === '\n') { line++; col = 1; } else col++;
      i++;
    }
  };
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { adv(1); continue; }
    if (src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') adv(1); continue; }
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new SyntaxError_('unterminated block comment', line, col);
      adv(end + 2 - i);
      continue;
    }
    const start = { line, col };
    if (UNICODE_OPS[c]) { toks.push({ t: 'p', v: UNICODE_OPS[c], ...start }); adv(1); continue; }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9_]/.test(src[j])) j++;
      const digits = src.slice(i, j).replace(/_/g, '');
      let suffix = null;
      const m = /^(u8|u16|u32|u64|usize|i8|i16|i32|i64|isize)\b/.exec(src.slice(j));
      if (m) { suffix = m[1]; j += m[1].length; }
      if (j < src.length && /[A-Za-z_]/.test(src[j])) throw new SyntaxError_('malformed number literal', line, col);
      toks.push({ t: 'num', v: BigInt(digits), suffix, ...start });
      adv(j - i);
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      const word = src.slice(i, j);
      toks.push({ t: KEYWORDS.has(word) ? 'kw' : 'id', v: word, ...start });
      adv(j - i);
      continue;
    }
    const p = PUNCT.find((q) => src.startsWith(q, i));
    if (!p) throw new SyntaxError_(`unexpected character '${c}'`, line, col);
    toks.push({ t: 'p', v: p, ...start });
    adv(p.length);
  }
  toks.push({ t: 'eof', v: '<end of input>', line, col });
  return toks;
}

const BINARY_LEVELS = [
  ['||'],
  ['&&'],
  ['==', '!=', '<', '<=', '>', '>='],
  ['+', '-'],
  ['*', '/', '%'],
];
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=']);

export function parse(src) {
  const toks = tokenize(src);
  let pos = 0;
  const peek = (k = 0) => toks[Math.min(pos + k, toks.length - 1)];
  const fail = (msg, tok = peek()) => { throw new SyntaxError_(msg, tok.line, tok.col); };
  const is = (t, v) => peek().t === t && (v === undefined || peek().v === v);
  const isP = (v) => is('p', v);
  const isKw = (v) => is('kw', v);
  const eat = (t, v) => {
    if (!is(t, v)) fail(`expected '${v ?? t}', found '${peek().v}'`);
    return toks[pos++];
  };
  const accept = (t, v) => (is(t, v) ? toks[pos++] : null);

  function parseType() {
    const tok = peek();
    if (tok.t === 'id' && (INT_TYPES[tok.v] || tok.v === 'bool')) { pos++; return tok.v; }
    if (isP('(') && peek(1).v === ')') { pos += 2; return 'unit'; }
    fail(`unsupported type '${tok.v}' (the subset has the integer types, bool and ())`);
  }

  function parseAttrs() {
    const attrs = { item: [], crate: [] };
    while (isP('#')) {
      pos++;
      const into = accept('p', '!') ? attrs.crate : attrs.item;
      eat('p', '[');
      let depth = 1;
      while (depth > 0) {
        const tok = toks[pos++];
        if (tok.t === 'eof') fail('unterminated attribute', tok);
        if (tok.v === '[') depth++;
        else if (tok.v === ']') depth--;
        else if (tok.t === 'id' && depth === 1) into.push(tok.v);
      }
    }
    return attrs;
  }

  function parseClause() {
    const kwTok = toks[pos++];
    const name = is('id') ? toks[pos++].v : null;
    eat('p', '{');
    const expr = parseExpr();
    eat('p', '}');
    return { name, expr, line: kwTok.line };
  }

  function parseFn(attrs) {
    accept('kw', 'pub');
    const fnTok = eat('kw', 'fn');
    const name = eat('id').v;
    eat('p', '(');
    const params = [];
    while (!isP(')')) {
      const mut = !!accept('kw', 'mut');
      const pname = eat('id').v;
      eat('p', ':');
      params.push({ name: pname, ty: parseType(), mut });
      if (!accept('p', ',')) break;
    }
    eat('p', ')');
    const ret = accept('p', '->') ? parseType() : 'unit';
    const requires = [], ensures = [];
    for (;;) {
      if (isKw('requires')) requires.push(parseClause());
      else if (isKw('ensures')) ensures.push(parseClause());
      else break;
    }
    const body = parseBlock();
    return { name, params, ret, requires, ensures, body, attrs, line: fnTok.line };
  }

  function parseBlock() {
    const open = eat('p', '{');
    const stmts = [];
    let tail = null;
    while (!isP('}')) {
      if (is('eof')) fail('unterminated block', open);
      if (isKw('let')) {
        const tok = toks[pos++];
        const mut = !!accept('kw', 'mut');
        const name = eat('id').v;
        const ty = accept('p', ':') ? parseType() : null;
        eat('p', '=');
        const init = parseExpr();
        eat('p', ';');
        stmts.push({ type: 'let', name, mut, ty, init, line: tok.line });
        continue;
      }
      if (isKw('while')) {
        const tok = toks[pos++];
        const cond = parseExpr();
        const invariants = [];
        while (isKw('invariant')) invariants.push(parseClause());
        const body = parseBlock();
        stmts.push({ type: 'while', cond, invariants, body, line: tok.line });
        continue;
      }
      if (isKw('return')) {
        const tok = toks[pos++];
        const value = isP(';') || isP('}') ? null : parseExpr();
        accept('p', ';');
        stmts.push({ type: 'return', value, line: tok.line });
        continue;
      }
      const expr = parseExpr();
      if (is('p') && ASSIGN_OPS.has(peek().v)) {
        if (expr.type !== 'var') fail('only a variable can be assigned to');
        const op = toks[pos++].v;
        const value = parseExpr();
        eat('p', ';');
        stmts.push({ type: 'assign', name: expr.name, op, value, line: expr.line });
        continue;
      }
      if (accept('p', ';')) { stmts.push({ type: 'expr', expr, line: expr.line }); continue; }
      if (isP('}')) { tail = expr; break; }
      if (expr.type === 'if' || expr.type === 'block') { stmts.push({ type: 'expr', expr, line: expr.line }); continue; }
      fail(`expected ';' or '}', found '${peek().v}'`);
    }
    eat('p', '}');
    return { type: 'block', stmts, tail, line: open.line };
  }

  function parseExpr() {
    // `==>` is the lowest-precedence operator and associates to the right.
    const left = parseBinary(0);
    if (isP('==>')) {
      const tok = toks[pos++];
      return { type: 'bin', op: '==>', l: left, r: parseExpr(), line: tok.line };
    }
    return left;
  }

  function parseBinary(level) {
    if (level === BINARY_LEVELS.length) return parseCast();
    let left = parseBinary(level + 1);
    while (is('p') && BINARY_LEVELS[level].includes(peek().v)) {
      const tok = toks[pos++];
      const right = parseBinary(level + 1);
      left = { type: 'bin', op: tok.v, l: left, r: right, line: tok.line };
      if (level === 2 && is('p') && BINARY_LEVELS[2].includes(peek().v)) fail('comparisons cannot be chained; use &&');
    }
    return left;
  }

  function parseCast() {
    let e = parseUnary();
    while (isKw('as')) {
      const tok = toks[pos++];
      e = { type: 'cast', e, ty: parseType(), line: tok.line };
    }
    return e;
  }

  function parseUnary() {
    if (isP('-') || isP('!')) {
      const tok = toks[pos++];
      return { type: 'unary', op: tok.v, e: parseUnary(), line: tok.line };
    }
    return parsePrimary();
  }

  function parseIf() {
    const tok = eat('kw', 'if');
    const cond = parseExpr();
    const then = parseBlock();
    let els = null;
    if (accept('kw', 'else')) els = isKw('if') ? parseIf() : parseBlock();
    return { type: 'if', cond, then, els, line: tok.line };
  }

  function parsePrimary() {
    const tok = peek();
    if (tok.t === 'num') { pos++; return { type: 'num', v: tok.v, suffix: tok.suffix, line: tok.line }; }
    if (tok.t === 'kw' && (tok.v === 'true' || tok.v === 'false')) { pos++; return { type: 'bool', v: tok.v === 'true', line: tok.line }; }
    if (tok.t === 'kw' && tok.v === 'if') return parseIf();
    if (tok.t === 'p' && tok.v === '{') return parseBlock();
    if (tok.t === 'p' && tok.v === '(') {
      pos++;
      const e = parseExpr();
      eat('p', ')');
      return e;
    }
    if (tok.t === 'id') {
      pos++;
      if (accept('p', '(')) {
        const args = [];
        while (!isP(')')) {
          args.push(parseExpr());
          if (!accept('p', ',')) break;
        }
        eat('p', ')');
        return { type: 'call', name: tok.v, args, line: tok.line };
      }
      return { type: 'var', name: tok.v, line: tok.line };
    }
    fail(`unexpected '${tok.v}'`);
  }

  const fns = [];
  const crateAttrs = [];
  while (!is('eof')) {
    const attrs = parseAttrs();
    crateAttrs.push(...attrs.crate);
    if (is('eof') && attrs.item.length === 0) break;
    if (!isKw('fn') && !isKw('pub')) fail(`expected a function, found '${peek().v}'`);
    fns.push(parseFn(attrs.item));
  }
  const seen = new Set();
  for (const f of fns) {
    if (seen.has(f.name)) throw new SyntaxError_(`function '${f.name}' is defined twice`, f.line, 1);
    seen.add(f.name);
  }
  return { fns, crateAttrs };
}

// Integer literals that appear anywhere in a function: used to seed boundary-value inputs.
export function collectConstants(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const n of node) collectConstants(n, out); return out; }
  if (node.type === 'num') out.add(node.v);
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (v && typeof v === 'object') collectConstants(v, out);
  }
  return out;
}
