// Builds the renderer of the user app into apps/user/dist/ (esbuild + Tailwind).
// Both apps use the shared UI components and theme. Setting ranges and color presets are read from the firmware
// sources at build time, so the app cannot drift from the device.
import { build } from 'esbuild';
import { mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import releases from './main/releases.cjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const UI = path.join(ROOT, 'packages/ui');
const OUT = path.join(HERE, 'dist');

// DF_SETTINGS_PARAMS (dotface_params.h): X(name, default, min, max, label)
async function deviceSchema() {
  const params = await readFile(path.join(ROOT, 'firmware/components/dotface/include/dotface_params.h'), 'utf8');
  const block = params.slice(params.indexOf('#define DF_SETTINGS_PARAMS'));
  const settings = [...block.matchAll(/X\((\w+),\s*([-\d.]+)f,\s*([-\d.]+)f,\s*([-\d.]+)f,/g)]
    .map(([, name, def, min, max]) => ({ name, def: +def, min: +min, max: +max }));
  const engine = await readFile(path.join(ROOT, 'firmware/components/dotface/src/dotface.c'), 'utf8');
  const table = engine.slice(engine.indexOf('s_presets[]'), engine.indexOf('PRESET_COUNT'));
  const presets = [...table.matchAll(/\{\s*0x([0-9a-fA-F]{6}),\s*"(\w+)"\s*\}/g)].map(([, rgb, name]) => ({ name, rgb: parseInt(rgb, 16) }));
  const faces = JSON.parse(await readFile(path.join(ROOT, 'firmware/components/dotface/assets/faces.json'), 'utf8'));
  const identities = Object.entries(faces.identities).map(([key, d], i) => ({ i, key, name: d.name, icon: d.icon }));
  if (settings.length < 10 || presets.length < 3 || !identities.length) throw new Error('could not read settings/presets from the firmware sources');
  return { settings, presets, identities };
}

export async function buildUser() {
  const t0 = Date.now();
  await mkdir(OUT, { recursive: true });
  await build({
    entryPoints: { app: path.join(HERE, 'src/main.jsx') },
    // classic script: module scripts from file:// are blocked as cross-origin
    outdir: OUT, bundle: true, format: 'iife', jsx: 'automatic', target: 'chrome130', minify: true,
    define: { 'process.env.NODE_ENV': '"production"', __DEVICE__: JSON.stringify(await deviceSchema()) },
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
  const hooksOut = path.join(OUT, 'companion');
  await mkdir(hooksOut, { recursive: true });
  for (const file of ['hook.py', 'policy.json']) {
    await copyFile(path.join(ROOT, 'tools/companion', file), path.join(hooksOut, file));
  }
  const testFirmware = path.join(hooksOut, 'test-firmware.bin');
  if (process.platform === 'win32' && process.env.AIC_BUNDLE_TEST_FIRMWARE === '1') {
    const { version } = JSON.parse(await readFile(path.join(HERE, 'package.json'), 'utf8'));
    const image = await readFile(path.join(ROOT, 'firmware/build/ai_companion.bin'));
    if (releases.imageVersion(image) !== version) throw new Error('Build matching test firmware before packaging');
    await writeFile(testFirmware, image);
  } else {
    await rm(testFirmware, { force: true });
  }
  return Date.now() - t0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  buildUser().then((ms) => console.log(`[user] built in ${ms} ms -> ${path.relative(ROOT, OUT)}`))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
