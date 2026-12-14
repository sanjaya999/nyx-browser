import * as fs from 'node:fs';
import * as path from 'node:path';
import { RULES_DIR } from './paths';
import type { HttpsFirstConfig, MediaHostsConfig, RuleConfigs, TrackingParamsConfig } from './types';

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

function assertStringArray(value: unknown, what: string): asserts value is string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new Error(`Invalid rule config: ${what} must be a string[]`);
  }
}

export function validateTrackingParams(c: TrackingParamsConfig): TrackingParamsConfig {
  if (c.version !== 1) throw new Error('tracking-params.json: unsupported version');
  assertStringArray(c.globalPrefixes, 'globalPrefixes');
  assertStringArray(c.globalParams, 'globalParams');
  assertStringArray(c.exceptHosts, 'exceptHosts');
  if (typeof c.scopedParams !== 'object' || c.scopedParams === null) throw new Error('tracking-params.json: scopedParams must be an object');
  for (const [k, v] of Object.entries(c.scopedParams)) assertStringArray(v, `scopedParams.${k}`);
  return c;
}

export function validateHttpsFirst(c: HttpsFirstConfig): HttpsFirstConfig {
  if (c.version !== 1) throw new Error('https-first.json: unsupported version');
  assertStringArray(c.neverUpgrade, 'neverUpgrade');
  assertStringArray(c.neverUpgradeIpRanges, 'neverUpgradeIpRanges');
  assertStringArray(c.fallbackErrors, 'fallbackErrors');
  if (!Number.isFinite(c.upgradeTimeoutMs) || c.upgradeTimeoutMs <= 0) throw new Error('https-first.json: upgradeTimeoutMs');
  if (!Number.isFinite(c.loopWindowMs) || c.loopWindowMs <= 0) throw new Error('https-first.json: loopWindowMs');
  return c;
}

export function validateMediaHosts(c: MediaHostsConfig): MediaHostsConfig {
  if (c.version !== 1) throw new Error('media-hosts.json: unsupported version');
  assertStringArray(c.visibilitySpoofExclude, 'visibilitySpoofExclude');
  assertStringArray(c.knownMediaHosts, 'knownMediaHosts');
  return c;
}

/** Load and validate `rules/*.json`. */
export function loadRuleConfigs(dir: string = RULES_DIR): RuleConfigs {
  return {
    trackingParams: validateTrackingParams(readJson<TrackingParamsConfig>(path.join(dir, 'tracking-params.json'))),
    httpsFirst: validateHttpsFirst(readJson<HttpsFirstConfig>(path.join(dir, 'https-first.json'))),
    mediaHosts: validateMediaHosts(readJson<MediaHostsConfig>(path.join(dir, 'media-hosts.json'))),
  };
}

export const RULE_CONFIG_FILES = ['tracking-params.json', 'https-first.json', 'media-hosts.json'] as const;
