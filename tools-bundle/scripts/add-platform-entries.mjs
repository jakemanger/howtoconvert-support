#!/usr/bin/env node
// Adds platform entries to the published, signed manifest without changing
// anything already in it, so existing installs see byte-identical entries.
//
//   node add-platform-entries.mjs add PUBLISHED_DIR ADDITIONS.json OUT_DIR --platform mac_x86_64 --public-key KEY
//   node add-platform-entries.mjs verify DIR --public-key KEY
//
// PUBLISHED_DIR holds the live manifest.json and manifest.json.sig. Its
// signature is checked first. ADDITIONS.json is a manifest from build-bundle.mjs
// for the new platform only. The result is unsigned; sign it with
// sign-manifest.mjs and check it with `verify`.
import { createPublicKey, verify } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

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

// Every value in `before` must be present and identical in `after`.
function unchanged(before, after, where = 'manifest') {
  if (before === null || typeof before !== 'object' || Array.isArray(before)) {
    if (!isDeepStrictEqual(before, after)) throw new Error(`${where} changed`);
    return;
  }
  if (after === null || typeof after !== 'object' || Array.isArray(after)) throw new Error(`${where} changed type`);
  for (const [key, value] of Object.entries(before)) {
    if (!(key in after)) throw new Error(`${where}.${key} was removed`);
    unchanged(value, after[key], `${where}.${key}`);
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
      target.platforms[name] = item;
      added.push(`${tool}/${name}: ${item.asset} ${item.sha256} ${item.size} bytes, minimumOS ${item.minimumOS ?? 'none'}`);
    }
  }
  if (!added.length) throw new Error('Nothing to add');
  const output = `${JSON.stringify(result, null, 2)}\n`;
  unchanged(published, JSON.parse(output));
  const outputParsed = JSON.parse(output);
  for (const [tool, entry] of Object.entries(outputParsed.tools)) {
    for (const name of Object.keys(entry.platforms)) {
      if (!published.tools[tool]?.platforms?.[name] && name !== platform) throw new Error(`${tool}/${name} is an unexpected addition`);
    }
  }
  await fs.mkdir(outDirectory, { recursive: true });
  await fs.writeFile(path.join(outDirectory, 'manifest.json'), output);
  console.log(`Published manifest verified; every published value is unchanged. Added:\n  ${added.join('\n  ')}`);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'add') await add(args);
  else if (command === 'verify') {
    const bytes = await verifiedManifest(args[0], option(args, '--public-key'));
    console.log(`${args[0]}/manifest.json: signature verifies (${bytes.length} bytes)`);
  } else throw new Error('Usage: add-platform-entries.mjs add|verify …');
}

main().catch(error => {
  console.error(error.message || error);
  process.exit(1);
});
