# Rust patterns in the token-savings benchmark

The [benchmark](benchmarks.md#multi-repo-reference-set) uses the same five grep
patterns for every reference repo (`GREP_PATTERNS` in the
[runner](../scripts/run-benchmark.ts)). This fixed workload makes runs
comparable, but several patterns do not represent common Rust syntax. The
reported Rust grep savings therefore describe these searches in the sampled
Tokio files, not Rust searches in general.

## The fixed workload

Four strings include a trailing space:

```json
["function ", "import ", "TODO", "class ", "interface "]
```

| Pattern | Rust equivalent | Effect |
| --- | --- | --- |
| `function ` | `fn`, `async fn` | Low match rate |
| `import ` | `use`, `pub use` | Low match rate |
| `class ` | `struct`, `enum` | Low match rate |
| `interface ` | `trait` | Low match rate |
| `TODO` | none (a comment convention) | Not affected by syntax; depends on the repo |

These are text searches, not syntax-aware queries. They count matching lines,
not functions, imports, types, or traits, and an incidental match in a comment
or string is still a match. In this illustrative file all five patterns match
the comment, while none of them finds the declarations below it:

```rust
// TODO: document the function import class interface examples
use std::io;
pub struct Task;
pub enum State { Ready }
pub trait Run { fn run(&self); }
async fn execute() {}
```

The trailing spaces matter: `class ` matches `class example`, but not `class,`
or `class` at the end of a line. A search such as
`rg -n 'use ' bench/refs/rust-project` illustrates a Rust-oriented import
search. It is not one of the measured patterns, nor is it a complete search for
every form of Rust import.

## Reading the saved result

The [saved JSON](benchmarks-v2.json) records a cross-language run on
2026-10-17 against `rust-project`, a sample of Tokio at commit `6c03e03`.
Its Rust grep mean ratio is **0.8782** (about **12.2% savings**), and its
pooled Rust overall ratio is **0.4466** (about **55.3% savings**). Savings are
`(1 - ratio) × 100%`; these are per-call sample means, not total session
savings. The same run shows the `rust-project` grep mean at
about **−12.2%**, against −30.4% for
`node-sdk` and −39.1% for `python-lib`.

The JSON's top-level `samples` and `aggregate` belong to the separate
plugin-self run, not Tokio. The reference section retains per-tool
aggregates, but not individual Rust grep
samples or match counts, so it cannot establish which patterns matched, how
many matches they produced, or why the Rust result differs from another repo.

A pattern with no output contributes no grep sample, not a zero-savings sample.
If no patterns produce samples, the grep aggregate defaults to ratio 1; that
fallback is not a measurement. Short results often need no truncation and can
have ratio 1. Each resulting pattern ratio has equal weight in the grep mean;
the number of grep samples also affects grep's weight in the pooled read, grep,
and edit mean. The edit samples are the same synthetic edits for all three
reference repos. Pattern choice and result size therefore matter when comparing
languages, independently of any differences in compression behavior.

The grep baseline is plain `rg -n` output, compared with the no-genome
fallback. The benchmark does not measure the genome-RAG path, search speed, or
language coverage.

## How to use it

- Compare Rust grep savings to other languages only with this caveat attached.
- Do not treat −12.2% as the savings of Rust-idiomatic searches.
- To assess Rust-specific searches, run a separately reported workload with
  representative Rust patterns, and record the repository revision, the exact
  patterns, and the sample and match counts. Do not substitute its results
  into the existing fixed-workload comparison. Measure timing separately if
  speed is the question.

See the [methodology guide](benchmark-methodology-guide.md) for aggregation and
reproduction details, and the
[pattern selection guide](benchmark-pattern-selection.md) for why the workload
is fixed.
