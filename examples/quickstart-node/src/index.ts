import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Speko } from '@spekoai/sdk';

const apiKey = process.env['SPEKO_API_KEY'];
if (!apiKey) {
  console.error('Missing SPEKO_API_KEY. Create a key (it starts with sk_speko_) in the dashboard.');
  process.exit(1);
}

// baseUrl and routerUrl come from SPEKO_API_URL and SPEKO_ROUTER_URL.
const speko = new Speko({ apiKey });

async function main() {
  console.log('=== speko.transcribe ===');
  const audioPath = resolve(import.meta.dirname, '..', 'sample.wav');
  const audio = await readFile(audioPath).catch(() => null);
  if (audio) {
    console.log(await speko.transcribe(audio, { language: 'en' }));
  } else {
    console.warn(`(no sample.wav at ${audioPath}: drop a short PCM16 WAV clip there to test transcribe)`);
  }

  console.log('\n=== speko.complete ===');
  const completion = await speko.complete({
    input: [
      { type: 'message', role: 'user', content: [{ type: 'text', text: 'Say hi in one short sentence.' }] },
    ],
    max_output_tokens: 64,
  });
  console.log(completion);

  console.log('\n=== speko.synthesize ===');
  const synth = await speko.synthesize('Welcome to Speko.', {
    audio: { encoding: 'pcm_s16le', sample_rate_hz: 24000, channels: 1 },
    language: 'en',
  });
  const outPath = resolve(import.meta.dirname, '..', 'out.pcm');
  await writeFile(outPath, synth.audio);
  console.log({ bytes: synth.audio.byteLength, provider: synth.provider, wroteTo: outPath });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
