# Proof receipt, v0

A receipt records one checker run. It says: *this checker version, with these parameters, gave this
verdict for the source with this hash.* It is not a proof and not an audit.

```json
{
  "spec": "openrattle.receipt/v0",
  "body": {
    "checker": "openrattle-checker@0.1.0",
    "functions": [{ "cases": 2000, "mode": "sampled", "name": "clamp", "verdict": "pass" }],
    "level": 0,
    "params": { "cases": 2000, "exhaustiveLimit": 65536, "fuel": 200000, "seed": 195936478 },
    "sourceHash": "0x…",
    "syntaxRef": "anthropics/rattle@3237c1496",
    "verdict": "pass"
  },
  "receiptHash": "0x…",
  "createdAt": "2026-12-20T12:00:00.000Z"
}
```

## Fields

| Field | Meaning |
|---|---|
| `body.checker` | Name and version of the tool that ran |
| `body.level` | `0` bounded check, `1` AI-assisted proof attempt, `2` Rattle toolchain build. Only `0` exists today |
| `body.verdict` | `pass`, `fail` or `inconclusive`, the worst verdict of the functions |
| `body.functions[].mode` | `exhaustive` (every input was run) or `sampled` |
| `body.functions[].cases` | Inputs that met `requires` and were run |
| `body.params` | Everything needed to repeat the run, including the seed |
| `body.sourceHash` | keccak256 of the UTF-8 source after turning `\r\n` and `\r` into `\n` |
| `body.syntaxRef` | The commit of `anthropics/rattle` whose contract syntax the subset follows |
| `receiptHash` | keccak256 of the canonical JSON of `body` |
| `createdAt` | When the receipt was made. Not hashed |

**Canonical JSON** is JSON with the keys of every object sorted by code unit and no whitespace.

## Reproducing

The run is deterministic: the same source, checker version and `params` give the same `body` and so
the same `receiptHash`. `openrattle verify file.rt receipt.json` repeats the run and compares. A
receipt whose verdict was edited by hand fails this, because the repeated run gives another hash.

## On chain

`ProofReceiptRegistry.record(receiptHash, sourceHash, level, passed, uri)` on Base stores the two
hashes, the level, `passed` (`verdict == "pass"`), the sender and the block time. `uri` may point to
the receipt JSON and the source. The registry does not check anything: it is a timestamped public
note, and anyone can record any hash. Trust comes from repeating the run, not from the chain.
