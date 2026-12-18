#!/usr/bin/env -S node --import tsx
import { Engine, type Options } from '../../core/src/engine.ts';
import { DomainError } from '../../core/src/errors.ts';
import { ZodError } from 'zod';
import { view, serve } from './view.ts';

const help = { usage: 'ce [--root DIR] <command> [subcommand] [args] [--flags] [--pretty]', commands: { init: '--name NAME --scope interior,hvac [--serve] [--port 4173]', status: '', undo: '', phase: 'complete PHASE | reopen PHASE | append --scope hvac', survey: 'import FILE [--skeleton FILE] | record FILE | resolve FILE --id ID | assume --id A --target ID --param FIELD --axis X --datum REF --value MM --rationale TEXT --by OWNER | gaps | svg | lock', module: 'define FILE | update FILE | list | inspect ID | remove ID', plan: 'place FILE | move --id ID --x MM --y MM [--along-wall MM] | rotate --id ID --rot DEG | remove ID | batch FILE | rebase | list | validate [--allow-violations]', elev: 'sync | set --id ID --height MM | annotate FILE | validate', build: '[--validate-ids]', view: 'serve [--port 4173] | stop | snap --tab audit|modules|2d|3d [--wall ID] | focus --id ID | selected' } };
export function parse(argv: string[]) {
  const options: Options = {}, positional: string[] = [];
  const booleans = new Set(['pretty', 'help', 'allow-violations', 'validate-ids', 'serve']);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) { positional.push(token); continue; }
    const [key, inline] = token.slice(2).split(/=(.*)/s);
    if (booleans.has(key)) options[key] = inline === undefined ? true : inline !== 'false';
    else if (inline !== undefined) options[key] = inline;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) options[key] = argv[++i];
    else throw new DomainError([{ code: 'missing_option_value', message: `--${key} requires a value` }]);
  }
  return { options, positional };
}
async function main() {
  let command = '', phase: string | null = null, pretty = false;
  // Dependency diagnostics must never corrupt the one-object stdout protocol.
  console.log = console.info = (...args) => console.error(...args);
  try {
    const { options, positional } = parse(process.argv.slice(2));
    pretty = Boolean(options.pretty); command = positional[0] ?? 'help';
    if (options.help || command === 'help') { process.stdout.write(JSON.stringify({ ok: true, exit_code: 0, phase, command, data: help, diagnostics: [], artifacts: [] }, null, pretty ? 2 : undefined) + '\n'); return; }
    const engine = new Engine(String(options.root ?? process.cwd()));
    const result = await engine.store.withLock(() => command === 'build' ? engine.build(options) : command === 'hvac' ? engine.hvacCommand(positional[1] ?? '', positional.slice(2), options) : command === 'view' ? view(engine, positional[1] ?? '', options) : engine.run(command, positional[1] ?? '', positional.slice(2), options));
    if (command === 'init' && options.serve) result.data.viewer = await serve(engine, options.port ? Number(options.port) : 4173);
    phase = engine.store.exists('.ce/phases.json') ? engine.phases().find(p => p.status === 'active')?.id ?? null : null;
    process.stdout.write(JSON.stringify({ ok: true, exit_code: 0, phase, command: positional.slice(0, 2).join(' '), data: result.data, diagnostics: result.diagnostics ?? [], artifacts: result.artifacts ?? [] }, null, pretty ? 2 : undefined) + '\n');
  } catch (error) {
    const domain = error instanceof DomainError || error instanceof ZodError;
    const exit_code = domain ? 2 : 1;
    const diagnostics = error instanceof DomainError ? error.diagnostics : error instanceof ZodError ? error.issues.map(i => ({ code: 'schema', message: i.message, path: i.path })) : [{ code: 'runtime', message: error instanceof Error ? error.message : String(error) }];
    process.stdout.write(JSON.stringify({ ok: false, exit_code, phase, command, data: error instanceof DomainError ? error.data : null, diagnostics, artifacts: [] }, null, pretty ? 2 : undefined) + '\n'); process.exitCode = exit_code;
  }
}
await main();
