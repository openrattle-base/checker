import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { check, checkWithReceipt, verifyReceipt, canonicalJson, hashSource, keccakHex, onchainArgs, parse } from '../src/index.js';

const example = (name) => readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8');
const only = (src, opts) => check(src, opts).functions[0];

test('keccak256 matches the known vectors', () => {
  assert.equal(keccakHex(''), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccakHex('abc'), '0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
});

test('every example gives its expected verdict', () => {
  for (const file of readdirSync(new URL('../examples/', import.meta.url))) {
    const expected = file.includes('_bug') ? 'fail' : 'pass';
    assert.equal(check(example(file)).verdict, expected, file);
  }
});

test('two u8 parameters are enumerated exhaustively', () => {
  const f = only(example('saturating_add.rt'));
  assert.equal(f.mode, 'exhaustive');
  assert.equal(f.cases, 65536);
});

test('a wrong ensures yields a counterexample with inputs and result', () => {
  const f = only('fn double(x: u8) -> u8 requires { x < 100 } ensures { result == x + x + 1 } { x + x }');
  assert.equal(f.verdict, 'fail');
  assert.equal(f.counterexample.kind, 'ensures');
  assert.deepEqual(f.counterexample.inputs, { x: '0' });
  assert.equal(f.counterexample.result, '0');
});

test('overflow fails a #[total] function but is allowed without the attribute', () => {
  const body = 'fn inc(x: u8) -> u8 ensures { result == x + 1 } { x + 1 }';
  const total = only('#[total] ' + body);
  assert.equal(total.verdict, 'fail');
  assert.equal(total.counterexample.kind, 'panic');
  assert.deepEqual(total.counterexample.inputs, { x: '255' });
  const partial = only(body);
  assert.equal(partial.verdict, 'pass');
  assert.equal(partial.panics, 1);
});

test('#![total] applies to the crate and #[partial] opts out', () => {
  const src = '#![total]\nfn a(x: u8) -> u8 { x + 1 }\n#[partial] fn b(x: u8) -> u8 { x + 1 }';
  const { functions } = check(src);
  assert.equal(functions[0].verdict, 'fail');
  assert.equal(functions[1].verdict, 'pass');
});

test('contracts use unbounded integers', () => {
  const f = only('#[total] fn top(x: u8) -> bool ensures { result == (x + 1 > 255) } { x == 255 }');
  assert.equal(f.verdict, 'pass');
});

test('a caller must establish the callee requires', () => {
  const src = 'fn half(x: u8) -> u8 requires { x % 2 == 0 } { x / 2 }\nfn use_it(x: u8) -> u8 { half(x) }';
  const f = check(src).functions[1];
  assert.equal(f.verdict, 'fail');
  assert.equal(f.counterexample.kind, 'call-requires');
  assert.deepEqual(f.counterexample.inputs, { x: '1' });
});

test('a broken loop invariant is reported', () => {
  const src = 'fn count(n: u8) -> u8 { let mut i: u8 = 0; while i < n invariant { i < n } { i += 1; } i }';
  const f = only(src);
  assert.equal(f.counterexample.kind, 'invariant');
});

test('a #[total] function that does not terminate fails on the step budget', () => {
  const f = only('#[total] fn spin(x: bool) -> bool { while true { } x }', { fuel: 500 });
  assert.equal(f.counterexample.kind, 'fuel');
});

test('unsatisfiable requires is inconclusive, not a pass', () => {
  const r = check('fn never(x: u32) -> u32 requires { x < 0 } ensures { false } { x }');
  assert.equal(r.verdict, 'inconclusive');
});

test('syntax and type errors are reported, not thrown', () => {
  const syn = check('fn broken(x: u8 -> u8 { x }');
  assert.equal(syn.verdict, 'error');
  assert.equal(syn.error.kind, 'syntax');
  assert.equal(syn.error.line, 1);
  const ty = check('fn mix(a: u8, b: i32) -> u8 { a + b }');
  assert.equal(ty.error.kind, 'type');
  assert.equal(check('').verdict, 'error');
  assert.equal(check('fn f() -> u8 { 300 }').error.kind, 'type');
});

test('Rattle\'s Unicode operators are accepted', () => {
  const ascii = parse('fn f(x: u8) -> u8 ensures { result == x && x <= 255 ==> true } { x }');
  const unicode = parse('fn f(x: u8) -> u8 ensures { result ≡ x ∧ x ≤ 255 → true } { x }');
  const strip = (o) => JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? String(v) : v));
  assert.equal(strip(unicode), strip(ascii));
});

test('casts wrap like Rust', () => {
  const f = only('#[total] fn low(x: u16) -> u8 ensures { result == x % 256 } { x as u8 }');
  assert.equal(f.verdict, 'pass');
  const g = only('#[total] fn sign(x: u8) -> i8 ensures { x >= 128 ==> result == x - 256 } { x as i8 }');
  assert.equal(g.verdict, 'pass');
});

test('receipts are deterministic and reproduce', () => {
  const src = example('clamp.rt');
  const a = checkWithReceipt(src, { createdAt: '2026-01-01T00:00:00.000Z' }).receipt;
  const b = checkWithReceipt(src.replace(/\n/g, '\r\n')).receipt;
  assert.equal(a.receiptHash, b.receiptHash, 'line endings do not change the receipt');
  assert.equal(a.body.sourceHash, hashSource(src));
  assert.equal(a.receiptHash, keccakHex(canonicalJson(a.body)));
  assert.deepEqual(verifyReceipt(src, a), { ok: true, reasons: [] });
  assert.notEqual(checkWithReceipt(src, { seed: 7 }).receipt.receiptHash, a.receiptHash);
});

test('verifyReceipt rejects a changed source, a forged verdict and a tampered hash', () => {
  const src = example('midpoint_bug.rt');
  const { receipt } = checkWithReceipt(src);
  assert.equal(receipt.body.verdict, 'fail');
  assert.equal(verifyReceipt(src + '\n// edit', receipt).ok, false);
  const forgedBody = { ...receipt.body, verdict: 'pass' };
  const forged = { ...receipt, body: forgedBody, receiptHash: keccakHex(canonicalJson(forgedBody)) };
  assert.equal(verifyReceipt(src, forged).ok, false);
  assert.equal(verifyReceipt(src, { ...receipt, receiptHash: '0x' + '00'.repeat(32) }).ok, false);
});

test('onchainArgs maps a receipt to the registry call', () => {
  const { receipt } = checkWithReceipt(example('clamp.rt'));
  assert.deepEqual(onchainArgs(receipt, 'ipfs://x'), {
    receiptHash: receipt.receiptHash, sourceHash: receipt.body.sourceHash, level: 0, passed: true, uri: 'ipfs://x',
  });
  assert.equal(onchainArgs(checkWithReceipt(example('midpoint_bug.rt')).receipt).passed, false);
});

test('canonicalJson sorts keys at every depth', () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] }), '{"a":[{"c":2,"d":1}],"b":1}');
});

test('signatures and tryCall let a caller run one input and see each contract', async () => {
  const { signatures, tryCall } = await import('../src/index.js');
  const src = '#[total]\npub fn inc(x: u8) -> u8\n    requires small { x < 200 }\n    ensures bigger { result > x }\n    ensures wrong { result == x }\n{\n    x + 1\n}\n';
  const [sig] = signatures(src);
  assert.equal(sig.name, 'inc');
  assert.deepEqual(sig.params, [{ name: 'x', ty: 'u8', range: ['0', '255'] }]);
  assert.deepEqual(sig.ensures.map((e) => e.name), ['bigger', 'wrong']);
  const ok = tryCall(src, 'inc', { x: '41' });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.result, '42');
  assert.deepEqual(ok.ensures.map((e) => e.ok), [true, false]);
  assert.equal(tryCall(src, 'inc', { x: '250' }).status, 'rejected');
  assert.equal(tryCall(src, 'inc', { x: '999' }).status, 'error');
  assert.equal(tryCall(src, 'inc', { x: 'abc' }).status, 'error');
  assert.equal(tryCall(src, 'nope', {}).status, 'error');
  const panics = tryCall('pub fn p(x: u8) -> u8 { x + 1 }', 'p', { x: '255' });
  assert.equal(panics.status, 'panic');
  assert.match(panics.message, /overflow/);
});
