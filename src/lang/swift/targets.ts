import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { promisify } from 'node:util';
import type { Origin } from '../../model/graph.js';

const run = promisify(execFile);

export interface TargetMap {
  originOf(relFile: string): Origin | 'excluded';
  sourceRoots: string[];
  /** Los targets de la raíz (pbxproj o Package.swift) deciden los orígenes; si no, se adivinan. */
  applied: boolean;
  /** Sin targets en la raíz, paquetes anidados deciden en su carpeta; fuera de ellos se adivina. */
  partial: boolean;
}

const EXCLUDED_DIRS = ['Pods', 'Carthage', '.build', 'DerivedData', 'node_modules'];
const RANK: Record<Origin, number> = { production: 3, 'other-target': 2, test: 1, debug: 0 };

function norm(p: string): string {
  return posix.normalize(p.replace(/\\/g, '/')).replace(/^\.\//, '');
}

function alwaysExcluded(rel: string): boolean {
  if (/(^|\/)Package(@swift-[\d.]+)?\.swift$/.test(rel)) return true;
  return rel.split('/').some((seg) => EXCLUDED_DIRS.includes(seg));
}

function best(a: Origin | null, b: Origin): Origin {
  return a === null || RANK[b] > RANK[a] ? b : a;
}

function originOfProduct(productType: string): Origin {
  if (productType === 'com.apple.product-type.application') return 'production';
  if (productType === 'com.apple.product-type.bundle.unit-test'
    || productType === 'com.apple.product-type.bundle.ui-testing') return 'test';
  return 'other-target';
}

function dirs(path: string): string[] {
  try {
    return readdirSync(path).filter((n) => statSync(join(path, n)).isDirectory());
  } catch { return []; }
}

/** Sin xcodeproj: SwiftPM (Sources/Tests) o archivos sueltos (todo producción). */
function layoutMap(root: string): TargetMap {
  const spm = existsSync(join(root, 'Package.swift'));
  const sourceRoots: string[] = [];
  if (spm) {
    for (const top of ['Sources', 'Tests']) {
      for (const t of dirs(join(root, top))) sourceRoots.push(`${top}/${t}`);
    }
  }
  return {
    sourceRoots,
    applied: spm,
    partial: false,
    originOf(relFile) {
      const rel = norm(relFile);
      if (alwaysExcluded(rel)) return 'excluded';
      if (!spm) return 'production';
      if (rel.startsWith('Sources/')) return 'production';
      if (rel.startsWith('Tests/')) return 'test';
      return 'excluded';
    },
  };
}

/** Un `.swift` que ningún target compila (no cuenta manifiestos ni dependencias como Pods). */
export function outsideTargets(map: TargetMap, relFile: string): boolean {
  const rel = norm(relFile);
  return rel.endsWith('.swift') && !alwaysExcluded(rel) && map.originOf(rel) === 'excluded';
}

const NESTED_MAX_DEPTH = 4;

/** Carpetas (relativas, posix) con un `Package.swift` debajo de la raíz, sin la raíz. */
async function nestedPackages(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string, depth: number): Promise<void> => {
    let entries;
    try { entries = await readdir(rel ? join(root, rel) : root, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || EXCLUDED_DIRS.includes(e.name) || e.name.endsWith('.xcodeproj')) continue;
      const sub = rel ? `${rel}/${e.name}` : e.name;
      if (existsSync(join(root, sub, 'Package.swift'))) out.push(sub);
      if (depth < NESTED_MAX_DEPTH) await walk(sub, depth + 1);
    }
  };
  await walk('', 1);
  return out.sort();
}

/**
 * Paquetes locales anidados (p. ej. junto a un .xcodeproj): sus `Sources/` y `Tests/` con las
 * mismas reglas que un paquete en la raíz, para archivos que el mapa base deja fuera. Si el mapa
 * base solo adivina (sin proyecto ni Package.swift en la raíz), el paquete decide en su carpeta.
 */
function withNestedPackages(base: TargetMap, root: string, pkgs: string[]): TargetMap {
  if (pkgs.length === 0) return base;
  const deepestFirst = [...pkgs].sort((a, b) => b.length - a.length);
  const roots = new Set(base.sourceRoots);
  for (const p of pkgs) {
    for (const top of ['Sources', 'Tests']) for (const t of dirs(join(root, p, top))) roots.add(`${p}/${top}/${t}`);
  }
  const inPackage = (rel: string): string | undefined => deepestFirst.find((p) => rel.startsWith(`${p}/`));
  return {
    sourceRoots: [...roots].sort(),
    applied: base.applied,
    partial: !base.applied,
    originOf(relFile) {
      const rel = norm(relFile);
      const o = base.applied || inPackage(rel) === undefined ? base.originOf(relFile) : 'excluded';
      if (o !== 'excluded') return o;
      if (alwaysExcluded(rel)) return 'excluded';
      const pkg = inPackage(rel);
      if (pkg === undefined) return 'excluded';
      const inner = rel.slice(pkg.length + 1);
      if (inner.startsWith('Sources/')) return 'production';
      if (inner.startsWith('Tests/')) return 'test';
      return 'excluded';
    },
  };
}

type Obj = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

interface SyncMember { root: string; origin: Origin; exceptions: string[] }

/** Mapa de pertenencia a partir del diccionario `objects` ya parseado del pbxproj. */
export function targetMapFromObjects(objects: Record<string, Obj>): TargetMap {
  // padre de cada objeto de grupo, para resolver rutas encadenadas por <group>
  const parentOf = new Map<string, string>();
  for (const [id, o] of Object.entries(objects)) {
    if (o.isa === 'PBXGroup') for (const c of strs(o.children)) parentOf.set(c, id);
  }
  const pathOf = (id: string): string => {
    const o = objects[id];
    if (!o) return '';
    const p = str(o.path) ?? '';
    const tree = str(o.sourceTree) ?? '<group>';
    if (tree === 'SOURCE_ROOT') return norm(p);
    if (tree !== '<group>') return norm(p);
    const parent = parentOf.get(id);
    const base = parent ? pathOf(parent) : '';
    return norm(posix.join(base, p));
  };
  const clean = (p: string): string => (p === '.' ? '' : p);

  const syncs: SyncMember[] = [];
  const files = new Map<string, Origin>();
  const sourceRoots = new Set<string>();

  for (const [targetId, t] of Object.entries(objects)) {
    if (t.isa !== 'PBXNativeTarget') continue;
    const origin = originOfProduct(str(t.productType) ?? '');
    for (const gid of strs(t.fileSystemSynchronizedGroups)) {
      const g = objects[gid];
      if (!g) continue;
      const exceptions: string[] = [];
      for (const eid of strs(g.exceptions)) {
        const e = objects[eid];
        if (e && e.isa === 'PBXFileSystemSynchronizedBuildFileExceptionSet' && str(e.target) === targetId) {
          exceptions.push(...strs(e.membershipExceptions).map(norm));
        }
      }
      const root = clean(pathOf(gid));
      syncs.push({ root, origin, exceptions });
      if (root) sourceRoots.add(root);
    }
    for (const pid of strs(t.buildPhases)) {
      const phase = objects[pid];
      if (!phase || phase.isa !== 'PBXSourcesBuildPhase') continue;
      for (const bid of strs(phase.files)) {
        const ref = str(objects[bid]?.fileRef);
        if (!ref || !objects[ref]) continue;
        const p = clean(pathOf(ref));
        if (!p) continue;
        files.set(p, best(files.get(p) ?? null, origin));
        const dir = posix.dirname(p);
        if (dir !== '.') sourceRoots.add(dir);
      }
    }
  }

  return {
    sourceRoots: [...sourceRoots].sort(),
    applied: true,
    partial: false,
    originOf(relFile) {
      const rel = norm(relFile);
      if (alwaysExcluded(rel)) return 'excluded';
      let found: Origin | null = files.get(rel) ?? null;
      for (const s of syncs) {
        if (s.root !== '' && !rel.startsWith(`${s.root}/`)) continue;
        const inner = s.root === '' ? rel : rel.slice(s.root.length + 1);
        if (s.exceptions.some((x) => inner === x || inner.startsWith(`${x}/`))) continue;
        found = best(found, s.origin);
      }
      return found ?? 'excluded';
    },
  };
}

function findXcodeproj(root: string): string | null {
  let names: string[];
  try { names = readdirSync(root); } catch { return null; }
  // solo se lee el primer .xcodeproj (orden alfabético)
  const hit = names.filter((n) => n.endsWith('.xcodeproj')).sort()[0];
  return hit ? join(root, hit) : null;
}

export async function loadTargetMap(projectRoot: string): Promise<TargetMap> {
  const [base, pkgs] = await Promise.all([baseTargetMap(projectRoot), nestedPackages(projectRoot)]);
  return withNestedPackages(base, projectRoot, pkgs);
}

async function baseTargetMap(projectRoot: string): Promise<TargetMap> {
  const proj = process.platform === 'darwin' ? findXcodeproj(projectRoot) : null;
  if (proj) {
    try {
      const { stdout } = await run('plutil', ['-convert', 'json', '-o', '-', join(proj, 'project.pbxproj')], {
        maxBuffer: 64 * 1024 * 1024,
        timeout: 15_000,
      });
      const parsed = JSON.parse(stdout) as { objects?: Record<string, Obj> };
      if (parsed.objects) return targetMapFromObjects(parsed.objects);
    } catch { /* plutil falló: reglas de disposición */ }
  }
  return layoutMap(projectRoot);
}
