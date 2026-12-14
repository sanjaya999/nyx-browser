#!/usr/bin/env node
/**
 * Build the Nyx adblock bundle.
 *
 *   node dist/cli-build-bundle.js [--seed] [--out <dir>] [--no-sync] [--quiet]
 *
 * Env: NYX_FILTERS=seed (offline, deterministic), SOURCE_DATE_EPOCH (reproducible timestamps).
 */
import * as path from 'node:path';
import { buildBundle } from './bundle';

interface CliArgs {
  seed: boolean;
  out?: string;
  sync: boolean;
  quiet: boolean;
  help: boolean;
}

export function parseCliArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { seed: false, sync: true, quiet: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--seed' || a === '--offline') args.seed = true;
    else if (a === '--no-sync') args.sync = false;
    else if (a === '--quiet' || a === '-q') args.quiet = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--out' || a === '-o') args.out = argv[++i];
    else if (a.startsWith('--out=')) args.out = a.slice('--out='.length);
    else throw new Error(`Unknown argument: ${a}`);
  }
  return args;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseCliArgs(argv);
  if (args.help) {
    process.stdout.write('Usage: nyx-build-bundle [--seed] [--out <dir>] [--no-sync] [--quiet]\n');
    return 0;
  }
  const log = args.quiet ? () => undefined : (m: string) => process.stderr.write(`[nyx-adblock] ${m}\n`);
  const started = Date.now();
  const res = await buildBundle({
    outDir: args.out ? path.resolve(args.out) : undefined,
    sync: args.sync,
    mode: args.seed ? 'seed' : undefined,
    log,
  });
  const m = res.manifest;
  const a = m.stats.android;
  const kb = (n: number) => `${(n / 1024).toFixed(0)} KiB`;
  process.stdout.write(
    [
      `Nyx adblock bundle -> ${res.outDir}`,
      `  mode=${m.mode} degraded=${m.degraded} engine=${m.engine.name}@${m.engine.version} resources=${m.engine.resources}`,
      `  desktop-ghostery.bin ${kb(m.stats.desktop.bytes)} (guard dropped ${m.stats.desktop.droppedByGuard} rules)`,
      `  ruleset.v1.json ${kb(a.bytes)}: ${a.blockedDomains} domains, ${a.exceptionDomains} exception domains, ${a.urlRules} url rules, ${a.cosmeticGlobal} global selectors, ${a.cosmeticDomains} cosmetic domains, ${a.scriptletDomains} scriptlet domains`,
      `  sources: ${m.sources.map((s) => `${s.id}${s.ok ? '' : '(FAILED)'}`).join(', ')}`,
      ...res.syncedTo.map((d) => `  synced -> ${d}`),
      `  done in ${((Date.now() - started) / 1000).toFixed(1)}s`,
      '',
    ].join('\n'),
  );
  return 0;
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      process.stderr.write(`[nyx-adblock] build failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exit(1);
    },
  );
}
