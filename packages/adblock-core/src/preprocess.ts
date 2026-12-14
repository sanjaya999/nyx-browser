import type { FilterTarget } from './types';

/**
 * Deterministic `!#if` / `!#else` / `!#endif` preprocessor (uBO / AdGuard
 * syntax) for Nyx build targets. Unknown identifiers evaluate to `false`;
 * malformed expressions evaluate to `false` (the block is dropped).
 * `!#include` directives are dropped (sub-lists are fetched as sources).
 */

export type PreprocessorEnv = Readonly<Record<string, boolean>>;

const COMMON_ENV: Record<string, boolean> = {
  true: true,
  false: false,
  env_chromium: true,
  env_edge: false,
  env_firefox: false,
  env_safari: false,
  env_legacy: false,
  env_mv3: false,
  env_devbuild: false,
  ext_ublock: true,
  ext_ubol: false,
  ext_abp: false,
  ext_devbuild: false,
  cap_html_filtering: false,
  cap_user_stylesheet: true,
  cap_ipaddress: false,
  adguard: false,
  adguard_ext_chromium: false,
  adguard_app_windows: false,
  adguard_app_mac: false,
  adguard_app_android: false,
  adguard_app_ios: false,
};

export const TARGET_ENV: Readonly<Record<FilterTarget, PreprocessorEnv>> = Object.freeze({
  desktop: Object.freeze({ ...COMMON_ENV, env_mobile: false, ext_ghostery: true, env_electron: true, nyx_desktop: true, nyx_android: false }),
  android: Object.freeze({ ...COMMON_ENV, env_mobile: true, ext_ghostery: false, env_electron: false, nyx_desktop: false, nyx_android: true }),
});

type Tok = { t: 'id'; v: string } | { t: 'op'; v: '!' | '&&' | '||' | '(' | ')' };

function tokenize(expr: string): Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  while (i < expr.length) {
    const c = expr[i]!;
    if (c === ' ' || c === '\t') {
      i++;
    } else if (c === '!' || c === '(' || c === ')') {
      out.push({ t: 'op', v: c });
      i++;
    } else if (expr.startsWith('&&', i) || expr.startsWith('||', i)) {
      out.push({ t: 'op', v: expr.slice(i, i + 2) as '&&' | '||' });
      i += 2;
    } else {
      const m = /^[A-Za-z0-9_]+/.exec(expr.slice(i));
      if (!m) return null;
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
    }
  }
  return out;
}

/** Evaluate a preprocessor condition (`env_mobile && !cap_html_filtering`). */
export function evaluateCondition(expr: string, env: PreprocessorEnv): boolean {
  const toks = tokenize(expr.trim());
  if (!toks || toks.length === 0) return false;
  let pos = 0;
  let ok = true;
  const peek = (): Tok | undefined => toks[pos];
  const isOp = (v: string): boolean => {
    const t = peek();
    return t !== undefined && t.t === 'op' && t.v === v;
  };
  const parseOr = (): boolean => {
    let v = parseAnd();
    while (isOp('||')) {
      pos++;
      const r = parseAnd();
      v = v || r;
    }
    return v;
  };
  const parseAnd = (): boolean => {
    let v = parseUnary();
    while (isOp('&&')) {
      pos++;
      const r = parseUnary();
      v = v && r;
    }
    return v;
  };
  const parseUnary = (): boolean => {
    if (isOp('!')) {
      pos++;
      return !parseUnary();
    }
    if (isOp('(')) {
      pos++;
      const v = parseOr();
      if (!isOp(')')) ok = false;
      else pos++;
      return v;
    }
    const t = peek();
    if (!t || t.t !== 'id') {
      ok = false;
      pos++;
      return false;
    }
    pos++;
    return env[t.v] === true;
  };
  const result = parseOr();
  if (!ok || pos !== toks.length) return false;
  return result;
}

/**
 * Apply `!#if` blocks for a target. Output uses `\n` line endings, trailing
 * whitespace trimmed; directive lines themselves are removed.
 */
export function preprocess(text: string, target: FilterTarget | PreprocessorEnv): string {
  const env: PreprocessorEnv = typeof target === 'string' ? TARGET_ENV[target] : target;
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/);
  const out: string[] = [];
  // Each frame: whether the current branch is active, and whether the parent was active.
  const stack: Array<{ parentActive: boolean; cond: boolean; inElse: boolean }> = [];
  let active = true;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    const trimmed = line.trimStart();
    if (trimmed.startsWith('!#')) {
      if (trimmed.startsWith('!#if ') || trimmed.startsWith('!#if(') || trimmed === '!#if') {
        const cond = evaluateCondition(trimmed.slice(4), env);
        stack.push({ parentActive: active, cond, inElse: false });
        active = active && cond;
        continue;
      }
      if (trimmed === '!#else' || trimmed.startsWith('!#else ')) {
        const top = stack[stack.length - 1];
        if (top && !top.inElse) {
          top.inElse = true;
          active = top.parentActive && !top.cond;
        }
        continue;
      }
      if (trimmed === '!#endif' || trimmed.startsWith('!#endif ')) {
        const top = stack.pop();
        if (top) active = top.parentActive;
        continue;
      }
      if (trimmed.startsWith('!#include')) continue;
      // Other `!#` directives are comments for our purposes.
      continue;
    }
    if (active) out.push(line);
  }
  return out.join('\n');
}
