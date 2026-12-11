#!/usr/bin/env node
// Records a newly built platform of an xcpkg tool (FFmpeg, ImageMagick) in
// bundle.config.json: its binary input, its corresponding-source set and the
// tool entry. Existing platforms and their settings are left as they are;
// sources shared with them only gain the new binary's hash in binaryArchives.
//
//   node tools-bundle/scripts/add-built-platform.mjs --tool ffmpeg --platform mac_x86_64 \
//     --like mac_arm64 --release-dir build/ffmpeg-release --sources-dir build/ffmpeg-sources
//
// --release-dir holds prepare-release.py's artifacts.json; --sources-dir holds
// collect-sources.py's source-index.json.
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { sourceAssetName } from './lib.mjs';

const configFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bundle.config.json');

function option(name) {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1]) throw new Error(`Missing ${name}`);
  return process.argv[index + 1];
}

const tool = option('--tool');
const platform = option('--platform');
const like = option('--like');
const releaseDirectory = option('--release-dir');
const sourcesDirectory = option('--sources-dir');
const buildSourcesName = { ffmpeg: 'ffmpeg-build-sources.tar.gz', magick: 'imagemagick-build-sources.tar.gz' }[tool];
if (!buildSourcesName) throw new Error(`No build-source archive known for ${tool}`);

const text = await fs.readFile(configFile, 'utf8');
const config = JSON.parse(text);
const toolConfig = config.tools[tool];
const template = toolConfig?.platforms?.[like];
if (!template) throw new Error(`${tool}/${like} is not configured`);
if (toolConfig.platforms[platform]) throw new Error(`${tool}/${platform} is already configured`);

const artifacts = JSON.parse(await fs.readFile(path.join(releaseDirectory, 'artifacts.json'), 'utf8'));
const binaries = artifacts.filter(item => item.root && item.filename.endsWith('.tar.xz'));
if (binaries.length !== 1) throw new Error('Expected exactly one prepared binary archive');
const [binary] = binaries;
const buildSources = artifacts.find(item => item.filename === buildSourcesName);
if (!buildSources) throw new Error(`${buildSourcesName} is missing from artifacts.json`);
const index = JSON.parse(await fs.readFile(path.join(sourcesDirectory, 'source-index.json'), 'utf8'));

const release = `https://github.com/${config.repository}/releases/download/${config.bundle}`;
const upstreamId = `${tool}-${platform}`;
if (config.upstream[upstreamId]) throw new Error(`upstream ${upstreamId} already exists`);
config.upstream[upstreamId] = { url: `${release}/${binary.filename}`, filename: binary.filename, sha256: binary.sha256 };

const bundle = [];
const added = [];
function useSource(record) {
  const preferred = template.sourceBundle.find(id => config.sources[id]?.sha256 === record.sha256);
  const existing = preferred || Object.keys(config.sources).find(id => config.sources[id].sha256 === record.sha256 && config.sources[id].attach);
  if (existing) {
    const source = config.sources[existing];
    if (!source.binaryArchives.includes(binary.sha256)) source.binaryArchives.push(binary.sha256);
    bundle.push(existing);
    return;
  }
  let id = record.id;
  if (config.sources[id]) id = `${id}-${platform}`;
  if (config.sources[id]) throw new Error(`Source id ${id} already exists with other contents`);
  config.sources[id] = {
    title: record.title,
    url: `${release}/${sourceAssetName(id, { filename: record.filename })}`,
    filename: record.filename,
    sha256: record.sha256,
    attach: true,
    binaryArchives: [binary.sha256],
    ...(record.upstreamUrl ? { upstreamUrl: record.upstreamUrl } : {}),
    ...(record.includesBuildInstructions ? { includesBuildInstructions: true } : {}),
  };
  bundle.push(id);
  added.push(`${id} (${record.filename})`);
}

for (const source of index.sources) {
  const id = source.filename.replace(/\.(tar\.gz|tar\.xz|tar\.bz2|tgz|txz|tbz2|tlz|zip|7z|crate)$/, '');
  const title = source.component && source.version && source.kind ? `${source.component} ${source.version} ${source.kind}` : source.filename;
  useSource({ id, title, filename: source.filename, sha256: source.sha256, upstreamUrl: source.url });
}
// The build scripts, notices and recipes for this platform's build.
const buildId = `${tool}-${platform}-build-sources`;
useSource({ id: buildId, title: `${toolConfig.name} build sources and notices (${platform})`, filename: `${buildId}.tar.gz`,
  sha256: buildSources.sha256, includesBuildInstructions: true });
if (!config.sources[bundle.at(-1)].includesBuildInstructions) throw new Error('The build-source archive must carry the build instructions');

toolConfig.platforms[platform] = {
  version: template.version,
  package: { type: 'tar-xz-dir', upstream: upstreamId, dir: binary.root },
  bin: template.bin,
  origin: template.origin,
  sources: [],
  minimumOS: binary.minimumOS,
  sourceBundle: bundle,
};
await fs.writeFile(configFile, `${JSON.stringify(config, null, 2)}\n`);
console.log(`Configured ${tool}/${platform}: ${binary.filename} (${binary.sha256}), minimumOS ${binary.minimumOS}`);
console.log(`Corresponding source: ${bundle.length} archives, ${added.length} new:\n  ${added.join('\n  ') || 'none'}`);
console.log(`Rename ${buildSourcesName} to ${buildId}.tar.gz before assembling.`);
