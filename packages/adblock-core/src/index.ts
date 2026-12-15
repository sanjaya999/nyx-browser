export * from './types';
export { PACKAGE_ROOT, REPO_ROOT, RULES_DIR, SEED_DIR, INJECTABLES_DIR, VECTORS_DIR, DEFAULT_BUNDLE_DIR, readPackageVersion } from './paths';
export { loadRuleConfigs, validateTrackingParams, validateHttpsFirst, validateMediaHosts, RULE_CONFIG_FILES } from './config';
export { cleanUrl, type CleanUrlResult } from './url-clean';
export {
  shouldUpgradeToHttps,
  decideHttpsUpgrade,
  upgradeUrl,
  isFallbackError,
  isIpInRanges,
  matchesNeverUpgrade,
  type HttpsUpgradeDecision,
  type HttpsUpgradeReason,
} from './https-first';
export { preprocess, evaluateCondition, TARGET_ENV, type PreprocessorEnv } from './preprocess';
export { applyGuard, isUnsafeFilterLine, normalizeListSyntax, NEVER_BLOCK_ANY, NEVER_BLOCK_HOST } from './guard';
export { FILTER_SOURCES, RESOURCES_SOURCE, SEED_SOURCE, getSource, type FilterSource, type FilterSourceKind } from './sources';
export {
  fetchAllLists,
  fetchList,
  readSeedList,
  readSeedDomains,
  resolveFilterMode,
  validateListText,
  sha256,
  type FetchAllOptions,
  type FetchAllResult,
  type FetchedList,
  type FetchLike,
} from './fetch';
export {
  compileAndroid,
  parseAndroidLine,
  computeToken,
  tokenCandidates,
  pruneRedundantSubdomains,
  isSupportedSelector,
  parseScriptletArgs,
  ALL_RESOURCE_TYPES,
  DEFAULT_ANDROID_LIMITS,
  GENERIC_TOKENS,
  type AndroidLimits,
  type CompileAndroidOptions,
  type CompileAndroidResult,
  type AndroidCompileStats,
  type TokenCandidate,
} from './compile-android';
export {
  AndroidMatcher,
  createAndroidMatcher,
  getAndroidCosmetics,
  cosmeticKeysForHost,
  patternToRegExp,
  type AndroidMatchRequest,
  type AndroidMatchResult,
  type AndroidCosmetics,
} from './match-android';
export {
  compileDesktop,
  deserializeDesktopEngine,
  matchDesktop,
  DESKTOP_ENGINE_CONFIG,
  type CompileDesktopOptions,
  type CompileDesktopResult,
  type DesktopMatchResult,
} from './compile-desktop';
export { INJECTABLES, INJECTABLE_NAMES, readInjectable, injectablePath, type InjectableName, type InjectableInfo } from './injectables';
export { buildBundle, buildTargetText, type BuildBundleOptions, type BuildBundleResult } from './bundle';
