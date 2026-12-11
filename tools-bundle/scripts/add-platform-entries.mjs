#!/usr/bin/env node
// Adds platform entries to the published, signed manifest without changing
// anything already in it, so existing installs see byte-identical entries.
//
//   node add-platform-entries.mjs add PUBLISHED_DIR ADDITIONS.json OUT_DIR --platform mac_x86_64 --public-key KEY
//     [--set-download-url TOOL/PLATFORM=URL]…
//   node add-platform-entries.mjs verify DIR --public-key KEY
//
// PUBLISHED_DIR holds the live manifest.json and manifest.json.sig. Its
// signature is checked first. ADDITIONS.json is a manifest from build-bundle.mjs
// for the new platform only. The result is unsigned; sign it with
// sign-manifest.mjs and check it with `verify`.
//
// --set-download-url replaces the downloadUrl of one published entry, for a
// vendor that moved the same file; it is the only published value that may
// change, and the caller checks the new link serves the recorded bytes.
import { createPublicKey, verify } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { PLATFORMS } from './lib.mjs';

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function option(args, name) {
  const index = args.indexOf(name);
  if (index < 0 || !args[index + 1]) throw new Error(`Missing ${name}`);
  return args[index + 1];
}

async function verifiedManifest(directory, publicKey) {
  const raw = Buffer.from(publicKey.trim(), 'base64');
  if (raw.length !== 32) throw new Error('The public key must be a base64 Ed25519 key');
  const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
  const bytes = await fs.readFile(path.join(directory, 'manifest.json'));
  const signature = Buffer.from((await fs.readFile(path.join(directory, 'manifest.json.sig'), 'utf8')).trim(), 'base64');
  if (!verify(null, bytes, key, signature)) throw new Error(`${directory}/manifest.json: signature does not verify`);
  return bytes;
}

// Every value in `before` must be present and identical in `after`, except the
// paths in `allowed`.
function unchanged(before, after, where = 'manifest', allowed = new Set()) {
  if (before === null || typeof before !== 'object' || Array.isArray(before)) {
    if (!allowed.has(where) && !isDeepStrictEqual(before, after)) throw new Error(`${where} changed`);
    return;
  }
  if (after === null || typeof after !== 'object' || Array.isArray(after)) throw new Error(`${where} changed type`);
  for (const [key, value] of Object.entries(before)) {
    if (!(key in after)) throw new Error(`${where}.${key} was removed`);
    unchanged(value, after[key], `${where}.${key}`, allowed);
  }
}

async function add(args) {
  const [publishedDirectory, additionsFile, outDirectory] = args;
  const platform = option(args, '--platform');
  const publicKey = option(args, '--public-key');
  const bytes = await verifiedManifest(publishedDirectory, publicKey);
  const text = bytes.toString('utf8');
  const published = JSON.parse(text);
  // The published file was written with JSON.stringify(…, null, 2); rewriting
  // it the same way must reproduce it exactly.
  if (`${JSON.stringify(published, null, 2)}\n` !== text) throw new Error('The published manifest does not round-trip exactly');
  const additions = JSON.parse(await fs.readFile(additionsFile, 'utf8'));
  if (additions.schema !== published.schema || additions.bundle !== published.bundle) throw new Error('Additions are for a different bundle');
  const result = JSON.parse(text);
  const added = [];
  for (const [tool, entry] of Object.entries(additions.tools)) {
    const target = result.tools[tool];
    if (!target) throw new Error(`${tool} is not in the published manifest`);
    for (const field of ['name', 'license', 'homepage', 'verifyArgs', 'notes', 'severity']) {
      if (!isDeepStrictEqual(target[field], entry[field])) throw new Error(`${tool}.${field} differs from the published manifest`);
    }
    for (const [name, item] of Object.entries(entry.platforms)) {
      if (name !== platform) throw new Error(`${tool}/${name}: only ${platform} entries may be added`);
      if (target.platforms[name]) throw new Error(`${tool}/${name} is already published`);
      // Insert in PLATFORMS order so the text diff is pure insertion too.
      const merged = { ...target.platforms, [name]: item };
      target.platforms = Object.fromEntries(Object.keys(merged)
        .sort((a, b) => PLATFORMS.indexOf(a) - PLATFORMS.indexOf(b)).map(key => [key, merged[key]]));
      added.push(`${tool}/${name}: ${item.asset} ${item.sha256} ${item.size} bytes, minimumOS ${item.minimumOS ?? 'none'}`);
    }
  }
  if (!added.length) throw new Error('Nothing to add');
  const moved = [];
  for (const [index, arg] of args.entries()) {
    if (arg !== '--set-download-url') continue;
    const match = /^([a-z]+)\/([a-z0-9_]+)=(https:\/\/\S+)$/.exec(args[index + 1] || '');
    if (!match) throw new Error('--set-download-url takes TOOL/PLATFORM=https://…');
    const [, tool, name, url] = match;
    const entry = result.tools[tool]?.platforms?.[name];
    if (!published.tools[tool]?.platforms?.[name]?.downloadUrl) throw new Error(`${tool}/${name} has no published downloadUrl to replace`);
    if (entry.downloadUrl === url) throw new Error(`${tool}/${name} already downloads from ${url}`);
    entry.downloadUrl = url;
    moved.push(`manifest.tools.${tool}.platforms.${name}.downloadUrl`);
  }
  const output = `${JSON.stringify(result, null, 2)}\n`;
  unchanged(published, JSON.parse(output), 'manifest', new Set(moved));
  const outputParsed = JSON.parse(output);
  for (const [tool, entry] of Object.entries(outputParsed.tools)) {
    for (const name of Object.keys(entry.platforms)) {
      if (!published.tools[tool]?.platforms?.[name] && name !== platform) throw new Error(`${tool}/${name} is an unexpected addition`);
    }
  }
  // A structural diff: every path that differs between the two manifests.
  const diff = { added: [], removed: [], changed: [] };
  (function compare(a, b, where) {
    const objects = [a, b].every(value => value !== null && typeof value === 'object' && !Array.isArray(value));
    if (!objects) {
      if (!isDeepStrictEqual(a, b)) diff.changed.push(where);
      return;
    }
    for (const key of Object.keys(a)) {
      if (!(key in b)) diff.removed.push(`${where}.${key}`);
      else compare(a[key], b[key], `${where}.${key}`);
    }
    for (const key of Object.keys(b)) if (!(key in a)) diff.added.push(`${where}.${key}`);
  })(published, outputParsed, 'manifest');
  if (diff.removed.length || !isDeepStrictEqual([...diff.changed].sort(), [...moved].sort())) throw new Error(`Published values changed: ${JSON.stringify(diff)}`);
  await fs.mkdir(outDirectory, { recursive: true });
  await fs.writeFile(path.join(outDirectory, 'manifest.json'), output);
  await fs.writeFile(path.join(outDirectory, 'manifest-diff.json'), `${JSON.stringify(diff, null, 2)}\n`);
  console.log(`Published manifest verified; every published value is unchanged${moved.length ? ` except ${moved.join(", ")}` : ""}. Added:\n  ${added.join('\n  ')}`);
  console.log(`Structural diff: ${diff.added.length} added, ${diff.removed.length} removed, ${diff.changed.length} changed. Added: ${diff.added.join(', ')}. Changed: ${diff.changed.join(', ') || 'none'}`);
}

// Lists the files a release still needs for the added entries; refuses a
// published file of the same name with different bytes.
async function releaseFiles(args) {
  const [distDirectory, publishedDirectory, signedDirectory, assetsFile] = args;
  const published = JSON.parse(await fs.readFile(path.join(publishedDirectory, 'manifest.json'), 'utf8'));
  const signed = JSON.parse(await fs.readFile(path.join(signedDirectory, 'manifest.json'), 'utf8'));
  const onRelease = new Map((await fs.readFile(assetsFile, 'utf8')).split('\n').filter(Boolean)
    .map(line => line.split('\t')).map(([name, size, digest]) => [name, { size: Number(size), digest }]));
  const needed = new Map();
  for (const [tool, entry] of Object.entries(signed.tools)) {
    for (const [platform, item] of Object.entries(entry.platforms)) {
      if (published.tools[tool]?.platforms?.[platform]) continue;
      if (!item.downloadUrl) needed.set(item.asset, { sha256: item.sha256, size: item.size });
      const parts = Array.isArray(item.correspondingSource) ? item.correspondingSource : item.correspondingSource ? [item.correspondingSource] : [];
      for (const part of parts) needed.set(part.asset, { sha256: part.sha256, size: part.size });
    }
  }
  const upload = [];
  for (const [name, expected] of needed) {
    const existing = onRelease.get(name);
    if (existing) {
      const digest = existing.digest?.replace(/^sha256:/, '');
      if (existing.size !== expected.size || (digest && digest !== expected.sha256)) throw new Error(`${name} is on the release with other contents`);
      continue;
    }
    const file = path.join(distDirectory, name);
    const stat = await fs.stat(file);
    if (stat.size !== expected.size) throw new Error(`${file} has the wrong size`);
    upload.push(file);
  }
  console.error(`${needed.size} files referenced by the added entries; ${needed.size - upload.length} already on the release, ${upload.length} to upload`);
  console.log(upload.join('\n'));
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'add') await add(args);
  else if (command === 'release-files') await releaseFiles(args);
  else if (command === 'verify') {
    const bytes = await verifiedManifest(args[0], option(args, '--public-key'));
    console.log(`${args[0]}/manifest.json: signature verifies (${bytes.length} bytes)`);
  } else throw new Error('Usage: add-platform-entries.mjs add|verify …');
}

main().catch(error => {
  console.error(error.message || error);
  process.exit(1);
});
