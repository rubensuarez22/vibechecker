import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const TSX = join(REPO, 'node_modules/.bin/tsx');
const CLI = join(REPO, 'src/cli.ts');

/** Corre la CLI; si imprime la URL se la detiene con SIGINT. */
function runCli(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((ok, bad) => {
    const p = spawn(TSX, [CLI, ...args], { cwd: REPO, env: { ...process.env, VIBECHECKER_SWIFT_INDEX: '/nonexistent' } });
    let out = '';
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 30_000);
    p.stdout.on('data', (d: Buffer) => {
      out += d.toString();
      if (out.includes('VibeChecker: http')) p.kill('SIGINT');
    });
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    p.on('error', bad);
    p.on('close', (code) => { clearTimeout(timer); ok({ code, out, err }); });
  });
}

describe('cli', () => {
  it('una carpeta que no existe: sale con 1 y un mensaje claro', async () => {
    const r = await runCli([join(tmpdir(), 'vc-no-existe-0000'), '--no-open']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('La carpeta no existe');
    expect(r.out).not.toContain('VibeChecker: http');
  }, 40_000);

  it('una ruta que es un archivo: sale con 1', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vc-cli-'));
    try {
      await writeFile(join(dir, 'x.txt'), 'x');
      const r = await runCli([join(dir, 'x.txt'), '--no-open']);
      expect(r.code).toBe(1);
      expect(r.err).toContain('no es una carpeta');
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 40_000);

  it('una carpeta sin archivos Swift: avisa pero abre igual', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vc-cli-'));
    try {
      const r = await runCli([dir, '--no-open']);
      expect(r.out).toContain('VibeChecker: http');
      expect(r.err).toContain('no hay archivos Swift');
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 40_000);

  it('una subcarpeta sin proyecto dentro de un repositorio: sube hasta el proyecto y lo dice', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'vc-cli-')));
    try {
      await mkdir(join(dir, '.git'));
      await mkdir(join(dir, 'MiApp.xcodeproj'));
      await mkdir(join(dir, 'App/Checkout'), { recursive: true });
      await writeFile(join(dir, 'App/Checkout/Cart.swift'), 'struct Cart {}\n');
      const r = await runCli([join(dir, 'App/Checkout'), '--no-open']);
      expect(r.out).toContain('VibeChecker: http');
      expect(r.out).toContain(`Proyecto Xcode encontrado en ${dir}; se analiza desde ahí.`);
      expect(r.err).not.toContain('No hay .xcodeproj');
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 40_000);

  it('sin proyecto Xcode ni paquete: avisa solo lo que se sabe al arrancar', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'vc-cli-')));
    try {
      await writeFile(join(dir, 'Cart.swift'), 'struct Cart {}\n');
      const r = await runCli([dir, '--no-open']);
      expect(r.out).toContain('VibeChecker: http');
      expect(r.err).toContain(`No hay .xcodeproj, .xcworkspace ni Package.swift en ${dir} ni en sus carpetas superiores dentro del repositorio: los targets se adivinan y la capa exacta depende de encontrar un índice.`);
      expect(r.out).not.toContain('se analiza desde ahí');
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 40_000);
});
