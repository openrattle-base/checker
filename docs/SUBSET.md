# The playground subset

The checker accepts a small language that borrows the *look* of Rattle contracts. It is not Rattle.
Real Rattle contracts are AnTT terms, and the Rattle toolchain proves them down to the bytes of an
x86-64 Linux executable. This subset is interpreted and tested.

## What is in it

| Feature | Notes |
|---|---|
| Functions | `fn name(a: T, mut b: T) -> T { .. }`, optional `pub`, calls between functions, recursion |
| Types | `u8 u16 u32 u64 usize i8 i16 i32 i64 isize bool ()` (`usize`/`isize` are 64-bit) |
| Statements | `let`, `let mut`, assignment and `+= -= *= /= %=`, `while`, `return`, `if`/`else` |
| Expressions | `+ - * / %`, comparisons, `&& || !`, `as` casts, blocks, `if` as a value, `min` `max` `abs` |
| Contracts | `requires name? { P }`, `ensures name? { Q }`, with `result` in `ensures` |
| Contract operators | `==>` (implies), and Rattle's spellings `≡ ≢ ≤ ≥ ∧ ∨ → ¬` |
| Attributes | `#[total]`, `#[never_panics]`, `#[partial]`, crate-wide `#![total]` / `#![never_panics]` |
| Loop invariants | `while c invariant name? { I } { .. }`: an OpenRattle extension, see below |

## Semantics

- **Code** follows Rust's debug-build rules. Integers have a fixed width. Overflow, division by zero
  and remainder by zero panic. `as` wraps. An unannotated integer `let` is `i32`.
- **Contracts** are evaluated over unbounded mathematical integers. `a + b` in an `ensures` never
  overflows, so `result == min(a + b, 255)` says what it reads as. Division truncates toward zero.
- **`requires`** is assumed for the function under check and *checked at every call site*: a caller
  that does not establish a callee's `requires` fails, as in Rattle.
- **No attribute**: the function may panic or run forever, and `ensures` only has to hold when it
  returns. **`#[never_panics]`**: a panic is a failure. **`#[total]`**: a panic is a failure, and so
  is running out of the step budget (reported as "possible non-termination").

## Differences from Rattle that matter

- No references, structs, enums, traits, generics, slices, `Vec`, `unsafe`, IO or threads. So there
  is no `.now` / `.old` / `.new`.
- Rattle keeps loop invariants and termination measures in `proofs/Invariants.antt`. The subset
  has an inline `invariant { .. }` clause that is checked at the loop head on every iteration.
- Rattle has no `==>` token: contracts there are AnTT, where implication is `→`. Both are accepted.
- A pass here is the absence of a counterexample. A pass in Rattle is a checked proof.

To write real Rattle, build the toolchain from https://github.com/anthropics/rattle (x86-64 Linux)
and read its guide.
