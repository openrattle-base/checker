#!/usr/bin/env node
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { checkWithReceipt, verifyReceipt, hashSource, onchainArgs, CHECKER_ID } from '../src/index.js';

const USAGE = `${CHECKER_ID}: L0 bounded contract checker (not a proof, not the Rattle compiler)

Usage:
  openrattle check <file.rt>... [--json] [--receipt <out.json>] [--cases N] [--seed N]
  openrattle verify <file.rt> <receipt.json>
  openrattle hash <file.rt>

Exit status: 0 all pass, 1 a check failed or was inconclusive, 2 bad input.`;

function expand(patterns) {
  // The shell may not expand globs (Windows), so handle a trailing *.ext here.
  return patterns.flatMap((p) => {
    if (!p.includes('*')) return [p];
    const dir = dirname(p);
    const re = new RegExp('^' + basename(p).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    return readdirSync(dir).filter((f) => re.test(f)).sort().map((f) => join(dir, f));
  });
}

function parseArgs(argv) {
  const flags = {}, files = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') flags.json = true;
    else if (a === '--receipt' || a === '--cases' || a === '--seed') {
      if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`);
      flags[a.slice(2)] = argv[++i];
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else files.push(a);
  }
  return { flags, files };
}

function describe(file, result) {
  const lines = [];
  if (result.verdict === 'error') return [`${file}: error: ${result.error.message}`];
  for (const f of result.functions) {
    const scope = f.mode === 'exhaustive' ? `all ${f.cases} inputs` : `${f.cases} sampled inputs`;
    if (f.verdict === 'pass') lines.push(`  pass  ${f.name}: no counterexample in ${scope}`);
    else if (f.verdict === 'inconclusive') lines.push(`  ????  ${f.name}: ${f.note}`);
    else {
      const ce = f.counterexample;
      const inputs = Object.entries(ce.inputs).map(([k, v]) => `${k} = ${v}`).join(', ');
      lines.push(`  FAIL  ${f.name}: ${ce.message}`);
      lines.push(`        counterexample: ${inputs || '(no inputs)'}${ce.result !== undefined ? `, result = ${ce.result}` : ''}`);
    }
  }
  return [`${file}: ${result.verdict}`, ...lines];
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') { console.log(USAGE); return 0; }
  const { flags, files } = parseArgs(rest);
  if (command === 'hash') {
    if (files.length !== 1) throw new Error('hash takes one file');
    console.log(hashSource(readFileSync(files[0], 'utf8')));
    return 0;
  }
  if (command === 'verify') {
    if (files.length !== 2) throw new Error('verify takes a source file and a receipt');
    const outcome = verifyReceipt(readFileSync(files[0], 'utf8'), JSON.parse(readFileSync(files[1], 'utf8')));
    console.log(outcome.ok ? 'receipt reproduces' : 'receipt does NOT reproduce:\n  ' + outcome.reasons.join('\n  '));
    return outcome.ok ? 0 : 1;
  }
  if (command === 'check') {
    const targets = expand(files);
    if (targets.length === 0) throw new Error('check needs at least one file');
    if (flags.receipt && targets.length !== 1) throw new Error('--receipt works with exactly one file');
    const options = {};
    if (flags.cases) options.cases = Number(flags.cases);
    if (flags.seed) options.seed = Number(flags.seed);
    if (Object.values(options).some((n) => !Number.isInteger(n) || n < 0)) throw new Error('--cases and --seed take non-negative integers');
    let status = 0;
    const out = [];
    for (const file of targets) {
      const { result, receipt } = checkWithReceipt(readFileSync(file, 'utf8'), options);
      if (result.verdict === 'error') status = 2;
      else if (result.verdict !== 'pass' && status === 0) status = 1;
      if (flags.receipt && receipt) writeFileSync(flags.receipt, JSON.stringify(receipt, null, 2) + '\n');
      if (flags.json) out.push({ file, result, receipt, onchain: receipt ? onchainArgs(receipt) : null });
      else {
        console.log(describe(file, result).join('\n'));
        if (receipt) console.log(`  receipt ${receipt.receiptHash}`);
      }
    }
    if (flags.json) console.log(JSON.stringify(out.length === 1 ? out[0] : out, null, 2));
    return status;
  }
  throw new Error(`unknown command '${command}'`);
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(`openrattle: ${e.message}`);
  process.exitCode = 2;
}
