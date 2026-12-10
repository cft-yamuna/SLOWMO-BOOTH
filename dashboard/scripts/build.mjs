import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';

await fs.mkdir('dist/server', { recursive: true });
await build({
  entryPoints: ['src/index.js'], outfile: 'dist/server/index.js', bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  loader: { '.html': 'text', '.css': 'text' },
  plugins: [{ name: 'browser-script-text', setup(build) {
    build.onResolve({ filter: /\?text$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.slice(0, -5)), namespace: 'raw-text' }));
    build.onLoad({ filter: /.*/, namespace: 'raw-text' }, async args => ({ contents: await fs.readFile(args.path, 'utf8'), loader: 'text' }));
  } }],
});
await fs.mkdir('dist/.openai', { recursive: true });
await fs.copyFile('.openai/hosting.json', 'dist/.openai/hosting.json');
console.log('Built dashboard Worker at dist/server/index.js');
