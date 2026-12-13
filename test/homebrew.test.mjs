import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createManifest, MANIFEST_NAME } from '../scripts/manifest.mjs';

const readJson = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const pkg = readJson('package.json');
const ipk = Buffer.from('not a real package');
const manifest = createManifest(pkg, ipk);

test('the Homebrew Channel repository lists this app and points to the latest release', () => {
  const { packages } = readJson('docs/apps.json');
  assert.equal(packages.length, 1);
  assert.equal(packages[0].id, pkg.webos.appId);
  assert.equal(packages[0].title, pkg.webos.title);
  assert.equal(packages[0].iconUri, manifest.iconUri);
  assert.equal(packages[0].manifestUrl, `${pkg.homepage}/releases/latest/download/${MANIFEST_NAME}`);
});

test('the manifest names the .ipk of the tagged release with its checksum', () => {
  const file = `${pkg.webos.appId}_${pkg.version}_all.ipk`;
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.ipkUrl, `${pkg.homepage}/releases/download/v${pkg.version}/${file}`);
  assert.equal(manifest.ipkHash.sha256, createHash('sha256').update(ipk).digest('hex'));
  assert.equal(manifest.ipkSize, ipk.length);
});
