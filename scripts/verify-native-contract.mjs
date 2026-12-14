#!/usr/bin/env node
/**
 * verify-native-contract.mjs — pre-build gate for the native↔JS bridge.
 *
 * Guards the exact crash class that white-looped the app at launch:
 * `TypeError: Cannot read property 'catch' of null` — JS chaining
 * .then/.catch onto a native SYNC Function (Kotlin Unit → JS null).
 *
 * Checks:
 *  1. btPlayer.ts must not declare `Promise<...>` for a wrapper whose
 *     native implementation is a sync `Function(...)` (a type lie that
 *     invites `null.catch` at every call site).
 *  2. No source file may chain .then/.catch/.finally directly on a
 *     wrapper/call of a sync native Function.
 *
 * Run: node scripts/verify-native-contract.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const KOTLIN =
  'modules/bt-player-core/android/src/main/java/com/btplayer/core/BtPlayerCoreModule.kt';
const BT_TS = 'src/native/btPlayer.ts';

const kt = readFileSync(KOTLIN, 'utf8');
// Greedy <...> so nested generics like AsyncFunction<Map<String, Any?>> parse.
const asyncFns = new Set(
  [...kt.matchAll(/\bAsyncFunction(?:<.*>)?\s*\(\s*"([A-Za-z0-9_]+)"/g)].map(
    (m) => m[1]
  )
);
const syncFns = new Set(
  [...kt.matchAll(/(?<!Async)\bFunction(?:<.*>)?\s*\(\s*"([A-Za-z0-9_]+)"/g)]
    .map((m) => m[1])
    .filter((n) => !asyncFns.has(n))
);
const allNativeFns = new Set([...asyncFns, ...syncFns]);

const errors = [];

// ── Check 1: Promise-typed wrappers over sync natives ────────────────────────
const btSrc = readFileSync(BT_TS, 'utf8');
const wrapperRe =
  /([A-Za-z0-9_]+)\s*:\s*(async\s*)?(?:\([^)]*\)|[A-Za-z0-9_]+)\s*(?::\s*([^=]+?))?\s*=>/g;
for (const m of btSrc.matchAll(wrapperRe)) {
  const [, name, isAsync, retType] = m;
  if (isAsync) continue; // async fn always returns a real Promise ✓
  const claimsPromise = /Promise\s*</.test(retType ?? '');
  if (claimsPromise && syncFns.has(name)) {
    errors.push(
      `${BT_TS}: wrapper "${name}" is typed Promise but native is a sync Function — ` +
        `callers doing .catch will hit null.catch and crash. Make the wrapper async.`
    );
  }
}

// ── Check 2: .then/.catch chained onto sync-native calls anywhere in src ─────
function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      if (entry === 'node_modules') continue;
      yield* walk(p);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      yield p;
    }
  }
}

// Wrappers declared `async` in btPlayer.ts adapt sync natives into real
// Promises — call-site chains on those are safe.
const asyncWrappers = new Set(
  [...btSrc.matchAll(/([A-Za-z0-9_]+)\s*:\s*async\b/g)].map((m) => m[1])
);

const chainRe =
  /\b(btPlayer|BtPlayerCore)\s*\.\s*([A-Za-z0-9_]+)\s*\((?:[^()]|\([^()]*\))*\)\s*\.\s*(then|catch|finally)\b/g;

for (const file of walk('src')) {
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(chainRe)) {
    const [, obj, name, op] = m;
    if (!syncFns.has(name)) continue;
    // BtPlayerCore.* bypasses our wrapper → always unsafe.
    // btPlayer.* is safe only when the wrapper is async.
    if (obj === 'BtPlayerCore' || !asyncWrappers.has(name)) {
      errors.push(
        `${relative('.', file)}: .${op}() chained on sync native "${name}" via ${obj} — ` +
          `it returns null/void, not a Promise (null.${op} crashes the app).`
      );
    }
  }
}

// ── Check 3: every BtPlayerCore.<fn> reference must exist natively ──────────
function* walkTs(dir) {
  yield* walk(dir);
}
for (const file of walkTs('src')) {
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(/\bBtPlayerCore\s*\.\s*([A-Za-z0-9_]+)\s*\(/g)) {
    if (!allNativeFns.has(m[1])) {
      errors.push(
        `${relative('.', file)}: calls BtPlayerCore.${m[1]}() which does not exist ` +
          `in the native module (undefined is not a function → startup crash).`
      );
    }
  }
}
for (const m of btSrc.matchAll(/\bBtPlayerCore\s*\.\s*([A-Za-z0-9_]+)\s*\(/g)) {
  if (!allNativeFns.has(m[1])) {
    errors.push(
      `${BT_TS}: wrapper calls BtPlayerCore.${m[1]}() which does not exist natively.`
    );
  }
}

// ── Report ───────────────────────────────────────────────────────────────────
console.log(
  `native contract: ${syncFns.size} sync Function(s), ${asyncFns.size} AsyncFunction(s)`
);
if (errors.length > 0) {
  console.error(`\n✗ ${errors.length} contract violation(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log('✓ no sync-native Promise misuse found');
