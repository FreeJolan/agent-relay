// Bundles each function into one self-contained ESM file under api/, so the
// deployed code is exactly what we test locally and Vercel needs no npm install
// (local installs go through a private mirror Vercel cannot reach).
import { build } from 'esbuild';

const entries = {
  ws: 'src/ws.ts',
  health: 'src/health.ts',
};

await build({
  entryPoints: entries,
  outdir: 'api',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // ws optionally loads these native add-ons inside try/catch.
  external: ['bufferutil', 'utf-8-validate'],
  // Bundled CommonJS dependencies (ws) call require() for Node built-ins.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'info',
});
