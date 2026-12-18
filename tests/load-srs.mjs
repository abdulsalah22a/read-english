// Loads src/srs.ts for the unit tests.
//
// Node 22 strips TypeScript types on its own, so this file is only a thin import.
// On an older Node the test falls back to esbuild, which the build already uses.
let srs;
try {
    srs = await import('../src/srs.ts');
} catch (error) {
    const { loadEsbuild } = await import('/skills/platform/files/render/common.mjs');
    const { readFileSync, writeFileSync, mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const esbuild = await loadEsbuild();
    const source = readFileSync(new URL('../src/srs.ts', import.meta.url), 'utf8');
    const built = await esbuild.transform(source, { loader: 'ts', format: 'esm' });
    await esbuild.stop();
    const dir = mkdtempSync(join(tmpdir(), 'srs-test-'));
    const file = join(dir, 'srs.mjs');
    writeFileSync(file, built.code);
    srs = await import(`file://${file}`);
}
export { srs };
