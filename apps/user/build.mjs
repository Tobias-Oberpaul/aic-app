// Builds the renderer of the user app into apps/user/dist/ (esbuild + Tailwind).
// Settings, colors, and identities come from the versioned device profile.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const UI = path.join(ROOT, 'packages/ui');
const OUT = path.join(HERE, 'dist');

export async function buildUser() {
  const t0 = Date.now();
  const { schema, settings, presets, identities } = JSON.parse(await readFile(path.join(HERE, 'device-profile.json'), 'utf8'));
  if (schema !== 1 || !settings?.length || !presets?.length || !identities?.length) {
    throw new Error('Invalid Companion device profile');
  }
  await mkdir(OUT, { recursive: true });
  await build({
    entryPoints: { app: path.join(HERE, 'src/main.jsx') },
    // classic script: module scripts from file:// are blocked as cross-origin
    outdir: OUT, bundle: true, format: 'iife', jsx: 'automatic', target: 'chrome130', minify: true,
    define: { 'process.env.NODE_ENV': '"production"', __DEVICE__: JSON.stringify({ settings, presets, identities }) },
    alias: { '@': path.join(HERE, 'src'), '@ui': UI },
    loader: { '.json': 'json' },
    sourcemap: 'linked', logLevel: 'warning',
  });
  const cssIn = path.join(HERE, 'src/styles.css');
  const motionCss = await readFile(path.join(ROOT, 'node_modules/@tobiasoberpaul/mdk/dist/styles/motion.css'), 'utf8');
  const tokens = await readFile(path.join(UI, 'theme.css'), 'utf8');
  const css = await postcss([tailwindcss(path.join(HERE, 'tailwind.config.cjs'))])
    .process(`${tokens}\n${await readFile(cssIn, 'utf8')}`, { from: cssIn });
  await writeFile(path.join(OUT, 'styles.css'), `${motionCss}\n${css.css}`);
  await copyFile(path.join(HERE, 'index.html'), path.join(OUT, 'index.html'));
  await copyFile(path.join(HERE, 'theme.js'), path.join(OUT, 'theme.js'));
  await copyFile(path.join(ROOT, 'packages/brand/favicon.svg'), path.join(OUT, 'favicon.svg'));
  let revision = null;
  try {
    revision = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: ROOT, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { /* Building from a source archive is supported. */ }
  await writeFile(path.join(OUT, 'build-info.json'), JSON.stringify({ revision }));
  return Date.now() - t0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  buildUser().then((ms) => console.log(`[user] built in ${ms} ms -> ${path.relative(ROOT, OUT)}`))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
