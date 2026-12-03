import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
const require = createRequire(import.meta.url);
let fixtureRoot: string;

// Run the emitted public entry point in a fresh Node process so source imports
// and test runner transforms cannot hide a stale published version.
const probe = `
import assert from 'node:assert/strict';
import { Speko } from '@spekoai/sdk';
const headers = [];
const sdk = new Speko({
  apiKey: 'sk_speko_synthetic',
  baseUrl: 'https://sdk.invalid',
  routerUrl: 'https://router.invalid',
});
const wav = new Uint8Array(44);
wav.set([82, 73, 70, 70], 0);
wav.set([87, 65, 86, 69], 8);
globalThis.fetch = async (_url, init) => {
  headers.push(new Headers(init.headers).get('user-agent'));
  return Response.json({});
};
await sdk.agents.list();
await sdk.transcribe(wav);
await sdk.synthesize('test', { audio: { encoding: 'pcm_s16le', sample_rate_hz: 24000, channels: 1 } });
globalThis.fetch = async (_url, init) => {
  headers.push(new Headers(init.headers).get('user-agent'));
  return new Response('event: response.completed\\ndata: {"stop_reason":"stop","usage":{}}\\n\\n');
};
for await (const _event of sdk.completeStream({ input: [], max_output_tokens: 1 })) {}
assert.equal(headers.length, 4);
console.log(JSON.stringify(headers));
`;

beforeAll(() => {
  fixtureRoot = mkdtempSync(join(tmpdir(), 'speko-sdk-version-'));
  // Compile outside the workspace with only the publish dependencies, without
  // a workspace SDK link or old output.
  cpSync(join(packageRoot, 'src'), join(fixtureRoot, 'src'), { recursive: true });
  cpSync(join(packageRoot, 'tsconfig.publish.json'), join(fixtureRoot, 'tsconfig.publish.json'));
  writeFileSync(join(fixtureRoot, 'package.json'), JSON.stringify(manifest));
  for (const dependency of ['@types/node', 'tslib']) {
    const target = join(fixtureRoot, 'node_modules', dependency);
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(dirname(require.resolve(`${dependency}/package.json`)), target, 'junction');
  }
  execFileSync(
    process.execPath,
    [
      require.resolve('typescript/lib/tsc.js'),
      '-p',
      'tsconfig.publish.json',
      '--outDir',
      join(fixtureRoot, 'dist'),
      '--tsBuildInfoFile',
      join(fixtureRoot, 'publish.tsbuildinfo'),
    ],
    { cwd: fixtureRoot, timeout: 30_000, stdio: 'inherit' },
  );
}, 35_000);

afterAll(() => {
  if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
});

describe('published SDK request version', () => {
  function packageForVersion(version: string) {
    const consumer = join(fixtureRoot, version);
    cpSync(join(fixtureRoot, 'dist'), join(consumer, 'dist'), { recursive: true });
    cpSync(join(packageRoot, 'scripts'), join(consumer, 'scripts'), { recursive: true });
    writeFileSync(join(consumer, 'package.json'), JSON.stringify({ ...manifest, version }));
    return consumer;
  }

  it('sends the package version across all four HTTP transports', () => {
    const consumer = packageForVersion(manifest.version);
    const output = execFileSync(process.execPath, ['--input-type=module', '--eval', probe], {
      cwd: consumer,
      env: { ...process.env, NODE_OPTIONS: undefined },
      timeout: 10_000,
      encoding: 'utf8',
    });
    expect(JSON.parse(output)).toEqual(Array(4).fill(`${manifest.name}/${manifest.version}`));
  });

  it('passes the actual publication check for the matching built package', () => {
    const consumer = packageForVersion(manifest.version);
    const output = execFileSync(process.execPath, ['scripts/check-package-version.mjs'], {
      cwd: consumer,
      timeout: 10_000,
      encoding: 'utf8',
    });
    expect(output).toContain(
      `SDK User-Agent matches package.json: ${manifest.name}/${manifest.version}`,
    );
  });

  it('blocks publication when a release changes metadata without the built request version', () => {
    const consumer = packageForVersion('0.0.0-release-version-probe');
    expect(() =>
      execFileSync(process.execPath, ['scripts/check-package-version.mjs'], {
        cwd: consumer,
        timeout: 10_000,
        stdio: 'pipe',
      }),
    ).toThrow('SDK User-Agent must match package.json before publication');
  });
});
