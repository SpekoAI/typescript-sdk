# @spekoai/sdk

Speko is a voice agent platform for business phone calls: teams build, test, run and monitor AI phone agents for scripted calls such as interviews, candidate screens and intake. It routes STT, LLM and TTS on numbers from the public benchmark at speko.com/benchmarks. Speko is based in San Francisco and is a Y Combinator S26 company.

`@spekoai/sdk` is the official TypeScript SDK for Speko: build AI phone agents, manage phone numbers, place calls, send SMS, and run speech-to-text, LLM and text-to-speech.

| | |
|---|---|
| Install | `npm install @spekoai/sdk@next` |
| Docs | https://docs.speko.ai/sdk |
| Site | https://speko.com |
| Benchmarks | https://speko.com/benchmarks |

## Installation

```bash
npm install @spekoai/sdk@next
# or
pnpm add @spekoai/sdk@next
```

## Quickstart

```ts
import { Speko } from '@spekoai/sdk';
import { readFile } from 'node:fs/promises';

// One key, two hosts: the API host for the platform, the router for speech and LLM.
// Both can come from SPEKO_API_URL and SPEKO_ROUTER_URL instead.
const speko = new Speko({
  apiKey: process.env.SPEKO_API_KEY!, // starts with sk_speko_
  baseUrl: process.env.SPEKO_API_URL,
  routerUrl: process.env.SPEKO_ROUTER_URL,
});

// Transcribe a PCM16 WAV clip
const { text, route } = await speko.transcribe(await readFile('./call.wav'), { language: 'es-MX' });

// Synthesize raw audio in the format you ask for
const speech = await speko.synthesize('Hello world', {
  audio: { encoding: 'pcm_s16le', sample_rate_hz: 24000, channels: 1 },
  language: 'en',
});

// Complete, or stream with completeStream
const { output } = await speko.complete({
  input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: 'Hi!' }] }],
  max_output_tokens: 256,
});
```

There are no default hosts. A call whose host is not set throws
`SpekoConfigError` and sends nothing. `baseURL` is accepted as an alias for
`baseUrl`. Upgrading from 0.x? See [MIGRATION.md](./MIGRATION.md).

## Tool calling

Pass `tools` to `complete`. The model answers with `function_call` items; run
the function and send the result back as a `function_result` item with the
whole history:

```ts
const tools = [{ name: 'book_slot', parameters: { type: 'object', properties: { time: { type: 'string' } } } }];
const first = await speko.complete({ input, tools, max_output_tokens: 256 });
for (const item of first.output) {
  if (item.type === 'function_call') {
    input.push(item, { type: 'function_result', call_id: item.call_id, result: await bookSlot(item.arguments) });
  }
}
const second = await speko.complete({ input, tools, max_output_tokens: 256 });
```

## Buying a phone number

`phoneNumbers.create` places an order. Pass the prices from the search result:
if the quote now exceeds them, the call is refused with HTTP 409 before any
order exists (search again for a fresh quote). Pass an idempotency key minted
once per intended order and stored with it: retrying with the same key and body
after a timeout returns the same order instead of buying twice. Mint a new key
only for a new, separately decided purchase (for example after an order ends
`failed`):

```ts
const [number] = await speko.phoneNumbers.searchAvailable({ country: 'US', areaCode: '415' });
// Save the order body and one key together before the first attempt. A retry
// after a timeout sends the same saved body with the same key; a changed body
// under that key is refused with 409 IDEMPOTENCY_KEY_CONFLICT.
const saved = {
  key: crypto.randomUUID(),
  body: {
    e164: number.e164,
    agentId: 'agent_123',
    expectedSetupPriceMicroUsd: number.setupPriceMicroUsd,
    expectedMonthlyPriceMicroUsd: number.monthlyPriceMicroUsd,
  },
};
// ...store `saved` in your database here; on a retry, load it instead...
let order = await speko.phoneNumbers.create(saved.body, { idempotencyKey: saved.key });
while (order.status === 'pending') {
  await new Promise((r) => setTimeout(r, 2000));
  order = await speko.phoneNumbers.getOrder(order.id);
}
```

Prices are micro-USD strings: `'1000000'` is $1.

## Programmable voice (call control)

`speko.callControl` drives **human** calls (on a browser softphone,
phones on the PSTN) the way Telnyx Call Control does. Every leg of a call has
an opaque `controlId`, and every verb is addressed to that handle, so a Telnyx
integration ports one command to one command.

```ts
// Come online so inbound can ring you, and hold the presence connection open.
import { PRESENCE_STALE_AFTER_MS } from '@spekoai/sdk';

// The API key authenticates the org; brokerId identifies this softphone.
const speko = new Speko({ apiKey: process.env.SPEKO_API_KEY, brokerId: 'broker-42' });

await speko.callControl.register();
const presence = await speko.callControl.presenceToken(); // -> { token, url, ... }
setInterval(() => speko.callControl.heartbeat(), PRESENCE_STALE_AFTER_MS / 3);

// Dial out. The call comes back with its legs attached, plus the room
// credentials for your own browser leg: you must be in the room before the far
// end answers, or the first moments are silent.
const { call, join } = await speko.callControl.dial({ to: '+12015551234' });
const mine = call.legs.find((leg) => leg.kind === 'browser')!;
const theirs = call.legs.find((leg) => leg.kind === 'pstn')!;
// In the browser, join the room with those credentials:
// VoiceConversation.create({ transportToken: join.token, transportUrl: join.url })

await speko.callControl.mute(mine.controlId);
// DTMF is addressed to the leg the tones are *for*: the customer's PSTN leg.
// (Speko relays them out through an in-room browser leg, because only a
// participant inside the room can publish SIP DTMF, but that's internal:
// naming a non-PSTN leg fails with UNSUPPORTED_COMMAND.)
await speko.callControl.dtmf(theirs.controlId, { digits: '1w2' });
await speko.callControl.transfer(mine.controlId, { to: '+12015559876', mode: 'warm' });
await speko.callControl.hangup(mine.controlId, { reason: 'resolved' });
```

Answering an inbound ring is the mirror image. A `RingOffer` arrives on the
presence connection carrying **your own** leg's `controlId`; take a room token
for it, connect, then answer:

```ts
// message: PresenceMessage, parsed off the presence data channel
if (message.type === 'incoming_call') {
  const credentials = await speko.callControl.join(message.controlId);
  await VoiceConversation.create({
    transportToken: credentials.token,
    transportUrl: credentials.url,
  });
  await speko.callControl.answer(message.controlId); // join the room first, then answer
}
```

The full verb set is `answer`, `hangup`, `bridge`, `hold`, `unhold`, `mute`,
`unmute`, `dtmf`, `transfer`, each resolving to the leg's post-command state,
so you never re-read to find out what you just did. `get`, `list`, and `events`
read calls back; `events` is the recorded equivalent of the Telnyx webhook
stream. The same events can be delivered as workspace webhooks (`call.initiated`
... `call.hangup`); those are sent once, without automatic retry, so treat
`events` as the durable record and reconcile from it.

### Broker identity

The API key authenticates the organization. `brokerId`, supplied once to
`new Speko({ apiKey, brokerId })`, identifies the softphone. The SDK includes it
automatically on `dial`, `join`, `register`, `heartbeat`, `setStatus`, and
`presenceToken`.

The command surface (`answer`, `hangup`, `hold`/`unhold`, `mute`/`unmute`,
`dtmf`, `bridge`, `transfer`, plus `get`, `list`, `events`) accepts API keys on
purpose: server-side automation acting on a live call is the point of a
programmable-voice API, and those are scoped by the leg's organization.

Two things differ from Telnyx and will bite if you assume otherwise:

- **`hold` is silent.** It is synthesized from mute + unsubscribe; with no
  music-on-hold source configured the held party hears nothing at all. Say so in
  your UI: callers read silence as a dropped call.
- **There is no SIP registrar.** Desk phones, third-party softphones, and other
  PBXes cannot register and be rung. Human legs are browser legs; `browser` and
  `pstn` are the only human-reachable leg kinds.

Errors carry stable codes on `SpekoApiError.code`, exported as
`VOICE_ERROR_CODES` so you can branch without string-matching prose.

> `speko.voice.dial(...)` is a different thing: it dials an **AI agent** out
> over the same telephony gateway. In 1.0 it returns `{ sessionId, callId, ... }`
> and its `intent` no longer takes `region` (see MIGRATION.md).

## Listen to a live call

`speko.calls.listen(callId)` mints a receive-only credential for one live call.
Call it on your backend when a user clicks play, then pass `token` and `url` to
`CallListener` from `@spekoai/client` in the browser.

```ts
const { token, url } = await speko.calls.listen(sessionId);
```

The token can join the call and receive its audio. It cannot publish audio or
data, and nobody on the call can see the listener. The token is accepted for 60
seconds, and a call takes five listeners at most. See the
[Listen to live calls guide](https://docs.speko.ai/guides/listen-to-live-calls).

## WhatsApp calls through your own Meta app

`speko.whatsapp.connect(...)` connects a WhatsApp Business number through your
own Meta app, so an agent answers WhatsApp calls to it. Speko stores the token
encrypted and never returns it.

```ts
const { id, number } = await speko.whatsapp.connect({
  accessToken: process.env.META_SYSTEM_USER_TOKEN!,
  phoneNumberId: '123456789012345',
  agentId: 'agent_123',
});
```

`speko.whatsapp.listNumbers()` lists the numbers, `updateNumber(id, { agentId })`
changes the agent, and `disconnect(connectionId)` revokes the stored token. See
the [WhatsApp guide](https://docs.speko.ai/whatsapp).

## Documentation

Full API reference and guides: <https://docs.speko.ai/sdk>

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE)
