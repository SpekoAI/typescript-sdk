# AGENTS.md

Guidance for AI coding agents working with `@spekoai/sdk`.

## What this is

`@spekoai/sdk` is the official TypeScript SDK for [Speko](https://speko.com), a voice agent platform for business phone calls. It builds AI phone agents, manages phone numbers, places calls, sends SMS, and runs speech-to-text, LLM and text-to-speech, with STT, LLM and TTS routed on numbers from the public benchmark at speko.com/benchmarks. Full voice stack: speech-to-text, text-to-speech, and LLM completion behind a single typed client.

## Install

```bash
npm install @spekoai/sdk@next
```

## Quickstart

```ts
import { Speko } from '@spekoai/sdk';

// One sk_speko_ key; the API host for the platform, the router for speech and LLM.
const speko = new Speko({
  apiKey: process.env.SPEKO_API_KEY!,
  baseUrl: process.env.SPEKO_API_URL,
  routerUrl: process.env.SPEKO_ROUTER_URL,
});
const { text } = await speko.transcribe(wavBytes, { language: 'es-MX' });
const speech = await speko.synthesize('Hello world', {
  audio: { encoding: 'pcm_s16le', sample_rate_hz: 24000, channels: 1 },
});
const { output } = await speko.complete({
  input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: 'Hi!' }] }],
  max_output_tokens: 256,
});
```

`completeStream` streams the LLM response. There are no default hosts: set both
options or `SPEKO_API_URL` and `SPEKO_ROUTER_URL`. 0.x code: see `MIGRATION.md`.

## Auth

Create an API key in the Speko dashboard and set `SPEKO_API_KEY`. Keys start with `sk_speko_`; the SDK refuses any other prefix. New accounts get starter credit with no card required.

## Agent resources

- Machine-readable docs index: <https://docs.speko.ai/llms.txt> (full corpus: <https://docs.speko.ai/llms-full.txt>)
- Hosted MCP server: `https://mcp.speko.ai/mcp` (Platform API key). One-command setup for Claude Code, Codex, OpenCode, and Cursor: `npx @spekoai/mcp@latest init`
- Full documentation: <https://docs.speko.ai>
- README in this repo covers tool calling and client options in more depth.

## Repo notes

The 1.x line lives on the `next` branch, published under the npm dist-tag `next`; `main` still carries 0.x. Tests run on GitHub Actions (`.github/workflows/ci.yml`). Wire fixtures in `test/fixtures` are copied from the platform's schemas and the router's relayapi spec at the commits they name; `test/wire.spec.ts` checks the SDK against them.
