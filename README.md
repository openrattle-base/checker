# OpenRattle checker

A bounded contract checker and proof-receipt builder for the OpenRattle playground.

> [!WARNING]
> This is **not** the Rattle compiler and it proves nothing. It runs a small Rattle-looking language
> on many inputs and looks for one that breaks a contract. OpenRattle is an independent community
> project, not affiliated with or endorsed by Anthropic. Unaudited; do not rely on it for anything
> that matters.

[Rattle](https://github.com/anthropics/rattle) is Anthropic's research language in which `requires`
and `ensures` contracts are proved all the way down to x86. Its toolchain needs x86-64 Linux and
Bazel, so trying the idea takes a while. This checker is the quick first step: write a function and
its contract, and in milliseconds get either a concrete counterexample or a receipt that says how
hard the checker looked.

```rattle
#[total]
pub fn midpoint(lo: u32, hi: u32) -> u32
    requires { lo <= hi }
    ensures { lo <= result && result <= hi }
{
    (lo + hi) / 2
}
```

```
$ npx openrattle check examples/midpoint_bug.rt
examples/midpoint_bug.rt: fail
  FAIL  midpoint: panics: arithmetic overflow in u32 (line 8)
        counterexample: lo = 1, hi = 4294967295
```

## Install

```
npm install @openrattle/checker      # not published to npm yet: install from this repository
npm install github:openrattle-base/checker
```

## Command line

```
openrattle check <file.rt>... [--json] [--receipt out.json] [--cases N] [--seed N]
openrattle verify <file.rt> <receipt.json>     # repeat the run and compare
openrattle hash <file.rt>                      # the sourceHash
```

Exit status is 0 when every function passes, 1 on a failure or an inconclusive run, 2 on bad input.

## Library

```js
import { checkWithReceipt, verifyReceipt, onchainArgs } from '@openrattle/checker';

const { result, receipt } = checkWithReceipt(source);
result.verdict;                 // 'pass' | 'fail' | 'inconclusive' | 'error'
result.functions[0].counterexample; // { inputs, kind, message, result } on a failure
onchainArgs(receipt);           // arguments for ProofReceiptRegistry.record
verifyReceipt(source, receipt); // { ok, reasons }
```

It runs in Node 18+ and in the browser, with one dependency (`@noble/hashes`).

## What a verdict means

| Verdict | Meaning |
|---|---|
| `pass`, mode `exhaustive` | Every input was run (the input space had at most 65,536 points). Under the subset's semantics the contract holds |
| `pass`, mode `sampled` | No counterexample among boundary values and seeded random inputs. Evidence, not proof |
| `fail` | A concrete input breaks an `ensures`, an invariant or a callee's `requires`, or makes a `#[total]` function panic or exhaust its step budget |
| `inconclusive` | No generated input met the `requires` |

## Documents

- [The playground subset](docs/SUBSET.md): the language and how it differs from Rattle
- [Receipt format](docs/RECEIPT_SPEC.md)

## Related repositories

- [openrattle](https://github.com/openrattle-base/openrattle): the site and playground
- [receipts](https://github.com/openrattle-base/receipts): the registry contract for Base
- [skills](https://github.com/openrattle-base/skills): Agent Skills for writing contracts and making receipts

## License

Apache-2.0. See [NOTICE](NOTICE).
