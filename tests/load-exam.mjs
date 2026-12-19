// Loads src/exam.ts for the unit tests.
//
// Node 22 strips TypeScript types on its own, so this is a thin import. On an
// older Node it falls back to esbuild, which the build already uses.
let exam;
try {
    exam = await import('../src/exam.ts');
} catch (error) {
    const { loadEsbuild } = await import('/skills/platform/files/render/common.mjs');
    const { readFileSync, writeFileSync, mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const esbuild = await loadEsbuild();
    const source = readFileSync(new URL('../src/exam.ts', import.meta.url), 'utf8');
    const built = await esbuild.transform(source, { loader: 'ts', format: 'esm' });
    await esbuild.stop();
    const dir = mkdtempSync(join(tmpdir(), 'exam-test-'));
    const file = join(dir, 'exam.mjs');
    writeFileSync(file, built.code);
    exam = await import(`file://${file}`);
}
export { exam };
