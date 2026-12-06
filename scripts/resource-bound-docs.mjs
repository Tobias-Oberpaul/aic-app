#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const suffix = '-documentation.md';
const start = '<!-- resource-bound:index:start -->';
const end = '<!-- resource-bound:index:end -->';
const ignoredDirectories = new Set(['node_modules', 'out', 'dist']);
const slash = value => value.split(path.sep).join('/');
const docName = name => `${name}${suffix}`;
const encode = value => value.split('/').map(part => encodeURIComponent(part).replace(/[()]/g, c => `%${c.charCodeAt(0).toString(16)}`)).join('/');
const label = value => value.replace(/[\[\]\\]/g, '\\$&');

function ignored(name, directory) {
  return name.startsWith('.') || (directory && ignoredDirectories.has(name)) ||
    (!directory && (name === 'package.json' || /^tsconfig.*\.json$/.test(name) || /^vite\.config\..+$/.test(name)));
}

// Examples in fenced code blocks must not become documentation claims or links.
function prose(text) {
  let fence = null;
  return text.split(/\r?\n/).filter(line => {
    const match = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (match) {
      if (!fence) fence = match[1];
      else if (match[1][0] === fence[0] && match[1].length >= fence.length && !match[2].trim()) fence = null;
      return false;
    }
    return !fence;
  }).join('\n');
}

function markers(text) {
  const starts = text.split(start).length - 1;
  const ends = text.split(end).length - 1;
  if (!starts && !ends) return { block: null };
  if (starts !== 1 || ends !== 1 || text.indexOf(start) > text.indexOf(end)) return { error: 'Invalid or duplicate index markers.' };
  return { block: text.slice(text.indexOf(start), text.indexOf(end) + end.length) };
}

export async function inventory(root, config) {
  // Document files in the checkout that Git tracks or would allow committing.
  const source = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8' });
  const excluded = new Set(config.exclude ?? []);
  const files = new Set();
  const directoriesInScope = new Set();
  for (const file of source.split('\0').filter(Boolean)) {
    if (excluded.has(file)) continue;
    const parts = file.split('/');
    if (parts.some((part, i) => ignored(part, i < parts.length - 1))) continue;
    files.add(file);
    for (let i = 1; i < parts.length; i++) directoriesInScope.add(parts.slice(0, i).join('/'));
  }

  const directories = [];
  async function walk(absolute, parent, inAssets) {
    const name = parent ? path.basename(absolute) : config.rootName;
    const relative = entry => slash(path.relative(root, path.join(absolute, entry.name)));
    const entries = (await fs.readdir(absolute, { withFileTypes: true }))
      .filter(entry => (entry.isDirectory() ? directoriesInScope : files).has(relative(entry)))
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const current = { absolute, name, parent, inAssets: inAssets || name === 'assets', files: [], children: [], docs: [], expected: new Map() };
    directories.push(current);
    for (const entry of entries) {
      if (ignored(entry.name, entry.isDirectory())) continue;
      if (entry.isDirectory()) current.children.push(await walk(path.join(absolute, entry.name), current, current.inAssets));
      else if (entry.name.endsWith(suffix)) current.docs.push(entry.name);
      else current.files.push(entry.name); // Symlinks are resources; never descend through them.
    }
    current.expected.set(docName(name), []);
    for (const file of current.files) {
      const target = docName(current.inAssets || file === 'README.md' ? name : file.split('.')[0]);
      if (!current.expected.has(target)) current.expected.set(target, []);
      current.expected.get(target).push(file);
    }
    return current;
  }
  await walk(root, null, false);
  return directories;
}

function navigation(directory, contents) {
  const description = absolute => {
    const [heading = '', line = ''] = (contents.get(absolute) ?? '').split('\n');
    const summary = line.trim() || heading.replace(/^#\s+/, '');
    // Keep summary words without transplanting relative Markdown links into a
    // different directory. The detailed explanation stays at its original path.
    const plain = summary.replace(/!?\[([^\]]*)\]\((?:<[^>]*>|[^)]*)\)/g, '$1').replace(/[`*_[\]<>\\]/g, '');
    return plain ? ` — ${plain}` : '';
  };
  const lines = [start, '## Navigation', ''];
  if (directory.parent) lines.push(`- Parent directory [${label(directory.parent.name)}/](../${encode(docName(directory.parent.name))})`);
  for (const name of [...directory.expected.keys()].sort()) {
    if (name !== docName(directory.name)) lines.push(`- Group [${label(name.slice(0, -suffix.length))}](${encode(name)})${description(path.join(directory.absolute, name))}`);
  }
  for (const topic of directory.docs.filter(name => !directory.expected.has(name))) {
    lines.push(`- Topic [${label(topic.slice(0, -suffix.length))}](${encode(topic)})${description(path.join(directory.absolute, topic))}`);
  }
  for (const child of directory.children) lines.push(`- Directory [${label(child.name)}/](${encode(child.name)}/${encode(docName(child.name))})${description(path.join(child.absolute, docName(child.name)))}`);
  if (lines.length === 3) lines.push('No other local groups or subdirectories.');
  lines.push(end);
  return lines.join('\n');
}

async function checkLinks(text, absolute, root, report) {
  // Inline code is not a Markdown link. Reference-style links are outside this format.
  const body = prose(text).replace(/`[^`\n]*`/g, '');
  for (const match of body.matchAll(/\[[^\]\n]*\]\((?:<([^>\n]+)>|([^\s)]+))\)/g)) {
    const href = match[1] ?? match[2];
    if (/^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(href)) continue;
    try {
      const target = decodeURIComponent(href.split(/[?#]/)[0]);
      if (!target) continue;
      const resolved = path.resolve(path.dirname(absolute), target);
      const relative = path.relative(root, resolved);
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        report(`Link leaves the project: ${href}`);
        continue;
      }
      // Check each component with lstat so a link cannot traverse an external symlink.
      let part = root;
      const segments = relative.split(path.sep).filter(Boolean);
      for (let i = 0; i < segments.length; i++) {
        part = path.join(part, segments[i]);
        const stat = await fs.lstat(part);
        if (stat.isSymbolicLink() && i < segments.length - 1) throw new Error('Symlink in link path');
      }
    } catch (error) {
      report(`Invalid local file link ${href}: ${error.code ?? error.message}`);
    }
  }
}

export async function run(mode, target = process.cwd()) {
  if (!['index', 'check'].includes(mode)) throw new Error('Usage: node documentation.mjs <index|check> [project-path]');
  const root = await fs.realpath(path.resolve(target));
  const config = JSON.parse(await fs.readFile(path.join(root, '.documentation.json'), 'utf8'));
  if (!/^[a-zA-Z0-9_-]+$/.test(config.rootName)) throw new Error('Invalid documentation rootName');
  const directories = await inventory(root, config);
  const topics = new Set(config.topics ?? []);
  const errors = [];
  const writes = [];
  const contents = new Map();
  // Read only regular docs once, including summaries used by local navigation.
  for (const directory of directories) {
    for (const name of new Set([...directory.expected.keys(), ...directory.docs])) {
      const absolute = path.join(directory.absolute, name);
      try {
        if (!(await fs.lstat(absolute)).isFile()) throw new Error('Documentation must be a regular file.');
        contents.set(absolute, (await fs.readFile(absolute, 'utf8')).replace(/\r\n/g, '\n'));
      } catch (error) {
        errors.push(`${slash(path.relative(root, absolute))}: ${error.code === 'ENOENT' ? 'Documentation is missing.' : error.message}`);
      }
    }
  }
  let documents = 0;
  for (const directory of directories) {
    for (const name of directory.docs.filter(name => !directory.expected.has(name))) {
      // Existing cross-resource guides are topics and remain in local navigation.
      const absolute = path.join(directory.absolute, name);
      const text = contents.get(absolute);
      const relative = slash(path.relative(root, absolute));
      if (!topics.delete(relative)) {
        errors.push(`${relative}: Orphaned group documentation or unregistered topic.`);
      }
      if (mode === 'check' && text) {
        await checkLinks(text, absolute, root, message => errors.push(`${relative}: ${message}`));
      }
    }
    for (const [name, files] of directory.expected) {
      const absolute = path.join(directory.absolute, name);
      const relative = slash(path.relative(root, absolute));
      const report = message => errors.push(`${relative}: ${message}`);
      const text = contents.get(absolute);
      if (text === undefined) continue;
      documents++;
      const [heading, summary] = text.split('\n');
      if (heading !== `# ${name.slice(0, -suffix.length)}`) report('Title must match the group or directory name.');
      if (!summary?.trim() || /^(?:#|<!--|```|\|)/.test(summary.trim())) report('Short description must be on line 2.');
      const marker = markers(text);
      if (marker.error) { report(marker.error); continue; }
      const explanation = prose(marker.block ? text.replace(marker.block, '') : text);
      for (const file of files) {
        const token = `\`${file}\``;
        const line = explanation.split('\n').find(value => value.includes(token) && /[\p{L}\p{N}]{2}/u.test(value.replaceAll(token, '').replace(/^[\s*|+-]+/, '')));
        if (!line) report(`File ${token} needs a short explanation.`);
      }
      // Canonical resource declarations start a paragraph or list item. Other
      // inline code can legitimately discuss contracts and is not an inventory.
      for (const match of explanation.matchAll(/^\s*(?:[-*]\s+)?`([^`\n]+)`(?=\s|[.:])/gm)) {
        const declared = match[1];
        if (declared.includes('.') && !/[\\/]/.test(declared) && !ignored(declared, false) &&
            !declared.endsWith(suffix) && !directory.files.includes(declared)) {
          report(`Stale file entry ${match[0].trim()}: local resource is missing.`);
        }
      }
      if (name === docName(directory.name)) {
        const expected = navigation(directory, contents);
        if (mode === 'index') {
          const next = marker.block ? text.replace(marker.block, expected) : `${text.trimEnd()}\n\n${expected}\n`;
          if (next !== text) writes.push({ absolute, text: next });
        } else if (marker.block !== expected) report('Navigation is missing or outdated; run docs:index.');
      }
      // index may repair stale generated links; check validates the final output.
      if (mode === 'check') await checkLinks(text, absolute, root, report);
    }
  }
  for (const topic of topics) errors.push(`${topic}: Registered topic is missing or now belongs to a resource group.`);
  // Preflight all documents before writing; never fill missing explanations with scaffolds.
  if (mode === 'index' && !errors.length) {
    for (const write of writes) await fs.writeFile(write.absolute, write.text, 'utf8');
  }
  return { errors, directories: directories.length, documents, updated: errors.length ? 0 : writes.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = await run(process.argv[2], process.argv[3]);
    for (const error of result.errors) console.error(error);
    if (result.errors.length) process.exitCode = 1;
    else console.log(`Documentation OK: ${result.directories} directories, ${result.documents} documents${process.argv[2] === 'index' ? `, ${result.updated} navigation sections updated` : ''}.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
