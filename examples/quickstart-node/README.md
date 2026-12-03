# Speko quickstart (Node)

A minimal example of `@spekoai/sdk` 1.x: `transcribe`, `complete` and
`synthesize` on the router, writing the synthesized audio to `out.pcm`
(16-bit PCM, 24 kHz, mono).

## Run

```bash
cd examples/quickstart-node
npm install
SPEKO_API_KEY=sk_speko_... \
SPEKO_API_URL='https://your-api-host' \
SPEKO_ROUTER_URL='https://your-router-host' \
npx tsx src/index.ts
```

Drop a short PCM16 WAV clip at `sample.wav` to exercise `transcribe`; without
it, the script runs only `complete` and `synthesize`.
