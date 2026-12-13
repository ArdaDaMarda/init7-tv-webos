// Writes dist/webosbrew.manifest.json, which tells Homebrew Channel the version, download URL and checksum
// of a release. docs/apps.json (the repository URL users add on the TV) points to it in the latest release.
// Usage: node scripts/manifest.mjs [path/to/app.ipk]     default: the package in dist/
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_NAME = 'webosbrew.manifest.json';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function createManifest(pkg, ipk) {
  const { appId, title } = pkg.webos;
  const sourceUrl = pkg.homepage;
  return {
    id: appId,
    version: pkg.version,
    type: 'web',
    title,
    appDescription: pkg.description,
    iconUri: `${sourceUrl.replace('github.com', 'raw.githubusercontent.com')}/main/assets/largeIcon.png`,
    sourceUrl,
    rootRequired: false,
    ipkUrl: `${sourceUrl}/releases/download/v${pkg.version}/${appId}_${pkg.version}_all.ipk`,
    ipkHash: { sha256: createHash('sha256').update(ipk).digest('hex') },
    ipkSize: ipk.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const name = `${pkg.webos.appId}_${pkg.version}_all.ipk`;
  const ipkPath = process.argv[2] || path.join(root, 'dist', name);
  if (path.basename(ipkPath) !== name) throw new Error(`Expected ${name}, got ${path.basename(ipkPath)}`);
  const manifest = createManifest(pkg, await readFile(ipkPath));
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'dist', MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Wrote dist/${MANIFEST_NAME} for ${manifest.id} ${manifest.version}`);
}
