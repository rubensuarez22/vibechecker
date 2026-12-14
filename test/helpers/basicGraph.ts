// Grafo real de fixtures/swift/Basic (Sources + Tests) con TargetMap + defaultConfig.
// Lo reutilizan las pruebas de capas, ciclos, métricas, sesión y vista.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FileFacts, ResolveContext } from '../../src/lang/analyzer.js';
import type { Graph } from '../../src/model/graph.js';
import { defaultConfig } from '../../src/core/config.js';
import { buildResolveContext } from '../../src/core/context.js';
import { loadSwiftFast } from '../../src/lang/swift/index.js';
import { loadTargetMap } from '../../src/lang/swift/targets.js';

export const BASIC_ROOT = fileURLToPath(new URL('../../fixtures/swift/Basic/', import.meta.url));

export interface BasicGraph { facts: Map<string, FileFacts>; graph: Graph; ctx: ResolveContext }

/** Archivos .swift relativos a root (posix), sin entrar en carpetas ocultas. */
function swiftFiles(root: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...swiftFiles(root, p));
    else if (e.name.endsWith('.swift')) out.push(p);
  }
  return out;
}

let cached: Promise<BasicGraph> | undefined;

/** Analiza todos los .swift de Basic que el TargetMap no excluye. Se calcula una vez por proceso. */
export function basicGraph(): Promise<BasicGraph> {
  cached ??= (async () => {
    const fast = await loadSwiftFast();
    const targets = await loadTargetMap(BASIC_ROOT);
    const files = swiftFiles(BASIC_ROOT).filter((f) => targets.originOf(f) !== 'excluded').sort();
    const facts = new Map(files.map((f) => [f, fast.analyzeFile(f, readFileSync(join(BASIC_ROOT, f), 'utf8'))]));
    const ctx = buildResolveContext(targets, defaultConfig(), facts);
    const { nodes, edges, unresolved } = fast.resolve(facts, ctx);
    const graph: Graph = {
      nodes: new Map(nodes.map((n) => [n.id, n])),
      edges: new Map(edges.map((e) => [e.id, e])),
      unresolved,
    };
    return { facts, graph, ctx };
  })();
  return cached;
}
