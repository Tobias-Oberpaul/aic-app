'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { prepare, applyPrepared } = require('./source-update.cjs');
const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec('git', args, { cwd, windowsHide: true })).stdout.trim();

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aic update '));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const origin = path.join(dir, 'origin'), root = path.join(dir, 'checkout with spaces');
  await fs.mkdir(origin);
  await git(origin, 'init', '-b', 'main');
  await git(origin, 'config', 'user.email', 'test@example.invalid');
  await git(origin, 'config', 'user.name', 'Update test');
  await fs.writeFile(path.join(origin, '.gitignore'), 'node_modules/\napps/user/dist/\n.aic-update/\n');
  await fs.writeFile(path.join(origin, 'version.txt'), 'old');
  await git(origin, 'add', '.'); await git(origin, 'commit', '-m', 'old');
  await git(dir, 'clone', origin, root);
  await git(root, 'config', 'user.email', 'test@example.invalid');
  await git(root, 'config', 'user.name', 'Update test');
  const original = await git(root, 'rev-parse', 'HEAD');
  for (const relative of ['node_modules', 'apps/user/node_modules', 'apps/user/dist']) {
    await fs.mkdir(path.join(root, relative), { recursive: true });
    await fs.writeFile(path.join(root, relative, 'marker'), 'old');
  }
  await fs.writeFile(path.join(origin, 'version.txt'), 'new');
  await git(origin, 'commit', '-am', 'new');
  let failDependencies = false, changeDuringBuild = false;
  const execute = async (command, args, cwd) => {
    if (command === 'git') {
      if (args[0] === 'fetch') args = ['fetch', '--', origin, 'main'];
      return git(cwd, ...args);
    }
    if (args[0] === '-e') return '';
    if (args[1] === 'ci') {
      if (failDependencies) throw new Error('Simulated dependency failure');
      await fs.mkdir(path.join(cwd, 'node_modules'), { recursive: true });
      await fs.writeFile(path.join(cwd, 'node_modules/marker'), 'new');
    } else {
      await fs.mkdir(path.join(cwd, 'apps/user/dist'), { recursive: true });
      await fs.writeFile(path.join(cwd, 'apps/user/dist/marker'), 'new');
      if (changeDuringBuild) await fs.writeFile(path.join(root, 'version.txt'), 'user edit');
    }
    return '';
  };
  const prepareUpdate = () => prepare(root, { node: 'test-node', npm: 'npm-cli.js', execute });
  return { root, original, execute, prepareUpdate,
    failDependencies: () => { failDependencies = true; },
    changeDuringBuild: () => { changeDuringBuild = true; } };
}

test('preparation preserves the running checkout; apply fast-forwards and launches the prepared runtime', async t => {
  const f = await fixture(t), prepared = await f.prepareUpdate();
  assert.equal(await git(f.root, 'rev-parse', 'HEAD'), f.original);
  assert.equal(await fs.readFile(path.join(f.root, 'node_modules/marker'), 'utf8'), 'old');
  let launched = false;
  await applyPrepared(prepared, { execute: f.execute, refresh: async () => 'new-electron', launch: async (root, program) => {
    assert.equal(program, 'new-electron');
    assert.equal(await git(root, 'rev-parse', 'HEAD'), prepared.target);
    for (const relative of ['node_modules', 'apps/user/node_modules', 'apps/user/dist']) {
      assert.equal(await fs.readFile(path.join(root, relative, 'marker'), 'utf8'), 'new');
    }
    launched = true;
  } });
  assert.ok(launched);
  assert.equal(await git(f.root, 'status', '--porcelain'), '');
});

test('local edits, untracked resources and non-main branches block updates', async t => {
  for (const kind of ['edit', 'untracked', 'branch']) {
    const f = await fixture(t);
    if (kind === 'branch') await git(f.root, 'checkout', '-b', 'my-work');
    else await fs.writeFile(path.join(f.root, kind === 'edit' ? 'version.txt' : 'notes.txt'), 'keep my work');
    await assert.rejects(f.prepareUpdate(), /local changes|main/);
    if (kind !== 'branch') assert.equal(await fs.readFile(path.join(f.root, kind === 'edit' ? 'version.txt' : 'notes.txt'), 'utf8'), 'keep my work');
  }
});

test('own commits are never reset to the remote branch', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.root, 'own.txt'), 'local commit');
  await git(f.root, 'add', '.'); await git(f.root, 'commit', '-m', 'local work');
  const head = await git(f.root, 'rev-parse', 'HEAD');
  await assert.rejects(f.prepareUpdate(), /own commits/);
  assert.equal(await git(f.root, 'rev-parse', 'HEAD'), head);
});

test('dependency failures leave the original app and source untouched', async t => {
  const f = await fixture(t); f.failDependencies();
  await assert.rejects(f.prepareUpdate(), /dependency failure/);
  assert.equal(await git(f.root, 'rev-parse', 'HEAD'), f.original);
  assert.equal(await fs.readFile(path.join(f.root, 'apps/user/node_modules/marker'), 'utf8'), 'old');
});

test('edits made while preparing are preserved and prevent installation', async t => {
  const f = await fixture(t); f.changeDuringBuild();
  await assert.rejects(f.prepareUpdate(), /local changes/);
  assert.equal(await fs.readFile(path.join(f.root, 'version.txt'), 'utf8'), 'user edit');
  assert.equal(await git(f.root, 'rev-parse', 'HEAD'), f.original);
});

test('a failed restart restores the original revision, dependencies and renderer', async t => {
  const f = await fixture(t), prepared = await f.prepareUpdate();
  await assert.rejects(applyPrepared(prepared, { execute: f.execute, refresh: async () => 'new-electron',
    launch: async () => { throw new Error('Simulated launch failure'); } }), /launch failure/);
  assert.equal(await git(f.root, 'rev-parse', 'HEAD'), f.original);
  for (const relative of ['node_modules', 'apps/user/node_modules', 'apps/user/dist']) {
    assert.equal(await fs.readFile(path.join(f.root, relative, 'marker'), 'utf8'), 'old');
  }
  assert.equal(await fs.readFile(path.join(f.root, 'version.txt'), 'utf8'), 'old');
});

test('a last-minute local edit blocks apply before changing the checkout', async t => {
  const f = await fixture(t), prepared = await f.prepareUpdate();
  await fs.writeFile(path.join(f.root, 'version.txt'), 'keep my edit');
  await assert.rejects(applyPrepared(prepared, { execute: f.execute }), /local changes/);
  assert.equal(await fs.readFile(path.join(f.root, 'version.txt'), 'utf8'), 'keep my edit');
  assert.equal(await git(f.root, 'rev-parse', 'HEAD'), f.original);
});
