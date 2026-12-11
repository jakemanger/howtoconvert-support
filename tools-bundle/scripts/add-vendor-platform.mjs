#!/usr/bin/env node
// Records an unchanged vendor download (e.g. The Document Foundation's Intel
// LibreOffice disk image) as a new platform of a tool, built from the same
// source release as an existing platform. The existing platform is untouched;
// its sources only gain the new binary's hash in binaryArchives.
//
//   node tools-bundle/scripts/add-vendor-platform.mjs --tool libreoffice --platform mac_x86_64 \
//     --like mac_arm64 --url URL --sha256 HASH --minimum-os 10.15
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const configFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bundle.config.json');
function option(name) {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1]) throw new Error(`Missing ${name}`);
  return process.argv[index + 1];
}
const [tool, platform, like, url, sha256, minimumOS] = ['--tool', '--platform', '--like', '--url', '--sha256', '--minimum-os'].map(option);
if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid sha256');
const config = JSON.parse(await fs.readFile(configFile, 'utf8'));
const toolConfig = config.tools[tool];
const template = toolConfig?.platforms?.[like];
if (!template || template.package.type !== 'as-is') throw new Error(`${tool}/${like} is not an unchanged vendor download`);
if (toolConfig.platforms[platform]) throw new Error(`${tool}/${platform} is already configured`);
const upstreamId = `${tool}-${platform}-${template.version}`;
if (config.upstream[upstreamId]) throw new Error(`upstream ${upstreamId} already exists`);
config.upstream[upstreamId] = { url, filename: decodeURIComponent(new URL(url).pathname.split('/').pop()), sha256 };
for (const id of template.sourceBundle) {
  const source = config.sources[id];
  if (!source.binaryArchives.includes(sha256)) source.binaryArchives.push(sha256);
}
toolConfig.platforms[platform] = {
  ...template,
  package: { ...template.package, upstream: upstreamId },
  minimumOS,
};
await fs.writeFile(configFile, `${JSON.stringify(config, null, 2)}\n`);
console.log(`Configured ${tool}/${platform} ${template.version} from ${url}, minimumOS ${minimumOS}, ${template.sourceBundle.length} source archives shared with ${like}`);
