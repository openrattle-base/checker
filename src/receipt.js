// Proof receipts: a small, canonical record of one checker run, and its keccak256 hash.
// The format is specified in docs/RECEIPT_SPEC.md.

import { keccak_256 } from '@noble/hashes/sha3';
import { check } from './check.js';

export const CHECKER_VERSION = '0.1.0';
export const CHECKER_ID = `openrattle-checker@${CHECKER_VERSION}`;
export const RECEIPT_SPEC = 'openrattle.receipt/v0';
// The commit of anthropics/rattle whose documentation the subset's contract syntax follows.
export const SYNTAX_REF = 'anthropics/rattle@3237c1496';
export const LEVEL_BOUNDED = 0;

const toHex = (bytes) => '0x' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export function keccakHex(text) {
  return toHex(keccak_256(new TextEncoder().encode(text)));
}

/** keccak256 of raw bytes (a Uint8Array), as 0x-prefixed hex. */
export function keccakBytesHex(bytes) {
  return toHex(keccak_256(bytes));
}

export function normalizeSource(source) {
  return source.replace(/\r\n?/g, '\n');
}

export function hashSource(source) {
  return keccakHex(normalizeSource(source));
}

// JSON with object keys sorted and no whitespace, so equal bodies give equal bytes.
export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function buildReceipt(source, result, { createdAt = new Date().toISOString() } = {}) {
  if (result.verdict === 'error') throw new Error('a run that ended in an error has no receipt');
  const body = {
    checker: CHECKER_ID,
    functions: result.functions.map((f) => ({ cases: f.cases, mode: f.mode, name: f.name, verdict: f.verdict })),
    level: LEVEL_BOUNDED,
    params: result.params,
    sourceHash: hashSource(source),
    syntaxRef: SYNTAX_REF,
    verdict: result.verdict,
  };
  return {
    spec: RECEIPT_SPEC,
    body,
    receiptHash: keccakHex(canonicalJson(body)),
    createdAt,
  };
}

/** Check a source and build its receipt in one step. */
export function checkWithReceipt(source, options = {}) {
  const result = check(source, options);
  const receipt = result.verdict === 'error' ? null : buildReceipt(source, result, options);
  return { result, receipt };
}

/**
 * Re-run the check that a receipt describes and compare. Returns `{ ok, reasons }`.
 * A receipt from another checker version cannot be reproduced by this one.
 */
export function verifyReceipt(source, receipt) {
  const reasons = [];
  if (receipt?.spec !== RECEIPT_SPEC) return { ok: false, reasons: [`unknown receipt spec '${receipt?.spec}'`] };
  const body = receipt.body;
  if (keccakHex(canonicalJson(body)) !== receipt.receiptHash) reasons.push('receiptHash does not match the receipt body');
  if (hashSource(source) !== body.sourceHash) reasons.push('the source does not match sourceHash');
  if (body.checker !== CHECKER_ID) {
    reasons.push(`receipt was made by ${body.checker}; this is ${CHECKER_ID}`);
    return { ok: false, reasons };
  }
  const { receipt: fresh } = checkWithReceipt(source, body.params);
  if (!fresh) reasons.push('re-running the check ends in an error');
  else if (fresh.receiptHash !== receipt.receiptHash) reasons.push('re-running the check gives a different result');
  return { ok: reasons.length === 0, reasons };
}

/** The arguments of ProofReceiptRegistry.record for a receipt. */
export function onchainArgs(receipt, uri = '') {
  return {
    receiptHash: receipt.receiptHash,
    sourceHash: receipt.body.sourceHash,
    level: receipt.body.level,
    passed: receipt.body.verdict === 'pass',
    uri,
  };
}
