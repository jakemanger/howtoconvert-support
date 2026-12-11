#!/usr/bin/env node
// Records a new platform of a tool whose package is a directory taken from an
// input archive (tar-gz-dir), like Pandoc's and TeX's. The existing platform is
// left as it is. Its corresponding sources are reused when they are the same
// bytes (--source-sha256 matches, or no new source is given) and then only gain
// the new input's hash in binaryArchives; otherwise a new source is recorded.
//
//   node tools-bundle/scripts/add-input-platform.mjs --tool pandoc --platform mac_x86_64 --like mac_arm64 \
//     --input FILE --input-id pandoc-mac_x86_64 --dir pandoc --minimum-os 11.0 \
//     [--source FILE --source-id ID --source-title TITLE]
//   node tools-bundle/scripts/add-input-platform.mjs --tool tex --platform mac_x86_64 --like mac_arm64 \
//     --input-id tex-mac-arm64-published-v0 --dir tex --minimum-os 11.0
// --input names a local file, recorded as a new upstream on this bundle's
// release; without it --input-id must name an existing upstream.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { sourceAssetName, sourceBundleIds } from './lib.mjs';

const configFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bundle.config.json');
const value = (name, required = true) => {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1]) { if (required) throw new Error(`Missing ${name}`); return null; }
  return process.argv[index + 1];
};
const sha256 = async file => crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');

const [tool, platform, like, inputId, dir, minimumOS] = ['--tool', '--platform', '--like', '--input-id', '--dir', '--minimum-os'].map(name => value(name));
const input = value('--input', false), source = value('--source', false);
const config = JSON.parse(await fs.readFile(configFile, 'utf8'));
const toolConfig = config.tools[tool];
const template = toolConfig?.platforms?.[like];
if (!template) throw new Error(`${tool}/${like} is not configured`);
if (toolConfig.platforms[platform]) throw new Error(`${tool}/${platform} is already configured`);
const release = `https://github.com/${config.repository}/releases/download/${config.bundle}`;

let inputHash;
if (input) {
  if (config.upstream[inputId]) throw new Error(`upstream ${inputId} already exists`);
  inputHash = await sha256(input);
  config.upstream[inputId] = { url: `${release}/${path.basename(input)}`, filename: path.basename(input), sha256: inputHash };
} else {
  if (!config.upstream[inputId]) throw new Error(`upstream ${inputId} is not configured`);
  inputHash = config.upstream[inputId].sha256;
}

let bundle = sourceBundleIds(template);
const sourceHash = source ? await sha256(source) : null;
const reused = !source || bundle.some(id => config.sources[id].sha256 === sourceHash);
if (reused) {
  if (source) bundle = bundle.filter(id => config.sources[id].sha256 === sourceHash);
  for (const id of bundle) if (!config.sources[id].binaryArchives.includes(inputHash)) config.sources[id].binaryArchives.push(inputHash);
} else {
  const id = value('--source-id');
  if (config.sources[id]) throw new Error(`Source id ${id} already exists`);
  const filename = path.basename(source);
  config.sources[id] = {
    title: value('--source-title'),
    url: `${release}/${sourceAssetName(id, { filename })}`,
    filename,
    sha256: sourceHash,
    attach: true,
    binaryArchives: [inputHash],
    includesBuildInstructions: true,
  };
  bundle = [id];
}

toolConfig.platforms[platform] = {
  version: template.version,
  package: { type: 'tar-gz-dir', upstream: inputId, dir },
  bin: template.bin,
  origin: template.origin,
  sources: [],
  minimumOS,
  sourceBundle: Array.isArray(template.sourceBundle) ? bundle : bundle[0],
};
await fs.writeFile(configFile, `${JSON.stringify(config, null, 2)}\n`);
console.log(`Configured ${tool}/${platform} ${template.version} from ${inputId} (${inputHash}), minimumOS ${minimumOS}`);
console.log(reused ? `Corresponding source: the same ${bundle.length} archive(s) as ${like}` : `Corresponding source: new archive ${bundle[0]} (${sourceHash})`);
