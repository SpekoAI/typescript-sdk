## 1.0.0

The SDK for the new Speko platform. Published under the `next` dist-tag. See [MIGRATION.md](./MIGRATION.md) for each change.

### Breaking

- Two hosts, no defaults: `baseUrl` (or `SPEKO_API_URL`) for the platform, `routerUrl` (or `SPEKO_ROUTER_URL`) for `transcribe`, `synthesize`, `complete` and `completeStream`. A call without its host throws `SpekoConfigError`.
- The API key must start with `sk_speko_`.
- A host must be an absolute http(s) URL with its authority written out: backslashes, whitespace and control characters are refused, because the URL parser would drop them or read them as slashes and could send the key to another host.
- `transcribe`, `synthesize`, `complete` and `completeStream` use the router's request and result shapes. `transcribe` accepts original audio containers on relays with native decoding, and PCM16 WAV on earlier relays. Native file results carry provider confidence when available.
- Removed: `realtime.connect`.
- `phoneNumbers.create` returns an order; `getOrder`, `listOrders` and `importNumber` are new, `importSipTrunk` is removed.
- Call, transfer, callback, report, number, KYB, usage and WhatsApp types follow the new platform.
- `voice.dial` returns `callId` and accepts `runMode: 's2s'`.

### Features

- `transcribeStream` follows router file events. `synthesizeStream` yields router audio chunks and `agents.tools.listChatTools` returns router function definitions.
- `sessions.stream` follows session status and transcript turns. Use workspace webhooks for call events.

- `SpekoApiError` carries the router's `hint`, `retryable` and `requestId`.

## 0.5.9

### Features

- `calls.sendMessage()` takes `mode: 'instruct'` to steer the agent on a live call. The agent follows the instruction from its next reply until the call ends, never speaks it and never mentions it. A later instruction wins where two conflict. An instruction is at most 1000 characters, and a call keeps at most 20. `CallMessageMode` is exported.

## 0.5.8

### Features

- `whatsapp` connects a WhatsApp Business number through your own Meta app, so an agent answers WhatsApp calls to it. `connect()` takes the access token, the app secret and the phone number ID, and returns the webhook URL and verify token for your Meta app. Speko stores the token and app secret encrypted and never returns them. `listNumbers()`, `updateNumber()` and `disconnect()` cover the rest. `WhatsAppConnection`, `WhatsAppNumber` and their params types are exported.

## 0.5.7

### Features

- `calls.listen(callId)` mints a receive-only credential for one live call. Pass `token` and `url` to `CallListener` from `@spekoai/client` to play the call in a browser. The token cannot publish audio or data, and the server accepts it for 60 seconds. `CallListenCredentials` is exported.

## 0.5.6

### Fixes

- `agents.list()` now returns `AgentListItem[]` instead of `AgentRow[]`. The API never sent `systemPrompt`, `promptVariables` or `extractionFields` in list entries, so those fields were always `undefined` at runtime. List entries carry `createdBy` instead. Read the full agent with `agents.get()`. `AgentListItem` and `AgentCreator` are exported.
- When the server hosts a realtime session on LiveKit, the error from `realtime.connect()` now names the model the server resolved, for example `openai:gpt-live-1`.

## 0.5.5

### Fixes

- `timeout` no longer stops a long stream. Before this release, one timer covered the response headers and the full body. Thus `synthesizeStream()`, `synthesize()`, `transcribe()` and `complete()` failed with `AbortError` after 30 s, even while audio or events kept arriving. Now `timeout` limits the wait for the response headers and each wait for the next body chunk. This is the same behavior as the Python SDK. Time that your code holds a chunk does not count.

### Behavior change

- A stream that keeps sending data now runs until it ends. If you used `timeout` as a limit on the total duration of a stream, pass `signal: AbortSignal.timeout(ms)` as the abort signal instead.

## 0.5.4

### Features

- Usage summaries carry the cost split: `minutesCost` (the per-minute call rate), `addOnCost` (telephony, speech-to-speech backend tokens, phone numbers) and `minutesBilledSeconds`. Each `UsageByProvider` row has a `chargeKind`: `minutes`, `add_on`, `included`, `free` or `byok`.

### Fixes

- `UsageByProvider.type` is optional and deprecated; the API never sends it.
- Phone number docs quote the current $2/month price.

## 0.5.3

### Fixes

- Send the SDK User-Agent on native realtime telemetry, OpenAI sideband, and entitlement renewal HTTP requests.
- Make SDK package tests portable outside the monorepo.

## 0.5.2

### Fixes

- Correct the SDK User-Agent version and verify it against package.json before publication.

## 0.4.2 (2026-06-05)

### 🚀 Features

- enhance Telephony SDK with KYB and call management features ([077ea9a2](https://github.com/SpekoAI/platform/commit/077ea9a2))
- Dashboard updates for the new phone calls section ([#425](https://github.com/SpekoAI/platform/pull/425))
- **sdk:** listChatTools, baseURL alias, integration tool source + AbortSignal ([4350efcf](https://github.com/SpekoAI/platform/commit/4350efcf))
- migrate from chroma to moss.dev ([1cf69e4c](https://github.com/SpekoAI/platform/commit/1cf69e4c))
- **benchmarks:** language-fidelity (anglicization) metric for s2s/multilingual ([#382](https://github.com/SpekoAI/platform/pull/382))
- **tts:** add model param, raise 50K char cap, ship /v1/voices catalog ([#323](https://github.com/SpekoAI/platform/pull/323))
- add org integration catalog ([#319](https://github.com/SpekoAI/platform/pull/319))
- support byo sip trunk numbers ([#318](https://github.com/SpekoAI/platform/pull/318))
- add background noise options ([aaabb6b3](https://github.com/SpekoAI/platform/commit/aaabb6b3))
- update package versions across multiple packages to ensure consistency and compatibility ([23c597d7](https://github.com/SpekoAI/platform/commit/23c597d7))

### 🩹 Fixes

- update sync message prefixes in dispatch workflows for consistency ([4e7816d2](https://github.com/SpekoAI/platform/commit/4e7816d2))

### ❤️ Thank You

- Abat
- Baymurat785 @Baymurat785
- Claude Opus 4.8 (1M context)
- Laroikin

## 0.4.0 (2026-05-12)

### 🚀 Features

- **sdk:** add `KnowledgeBases` resource — `create`, `list`, `get`, `delete`, document CRUD (`listDocuments`, `getDocument`, `createDocument`, `finalizeDocument`, `deleteDocument`), plus ergonomic wrappers `uploadDocument` (3 round-trips collapsed into one) and `pollDocumentReady` (default 2 min timeout). Accessible as `speko.knowledgeBases`.
- **sdk:** add `Agents` resource — full CRUD plus `attachPhoneNumber` / `detachPhoneNumber` helpers that route through `PATCH /v1/phone-numbers/:id`. Sub-resource `speko.agents.tools` mirrors the `/v1/agents/:agentId/tools` CRUD with typed inline / webhook / builtin source variants.
- **sdk:** narrower `AgentIntent.optimizeFor` union (`'latency' | 'quality' | 'cost'`) reflecting the actual server schema for agents — distinct from the broader `RoutingIntent.optimizeFor`.

### ❤️ Thank You

- Baymurat785 @Baymurat785
- Claude Opus 4.7 (1M context)

## 0.3.0 (2026-05-02)

### 🚀 Features

- **adapter-livekit:** wire tool calls through /v1/complete ([#105](https://github.com/SpekoAI/platform/pull/105))
- **dashboard:** /phone-numbers page — buy + edit + release US numbers ([ec3d541](https://github.com/SpekoAI/platform/commit/ec3d541))
- **telephony:** Telnyx outbound + inbound + phone number CRUD ([c5cc1f0](https://github.com/SpekoAI/platform/commit/c5cc1f0))

### ❤️ Thank You

- Baymurat785 @Baymurat785
- Claude Opus 4.7 (1M context)

# Changelog

All notable changes to `@spekoai/sdk` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `VoiceDialParams.channel` (`'phone' | 'whatsapp'`): `voice.dial({ channel: 'whatsapp' })`
  calls the destination on WhatsApp from one of the workspace's WhatsApp numbers.
- `speko.agents.tools.listChatTools(agentId)` — fetches an agent's registered
  tools and converts them into the `ChatTool[]` shape `complete()` accepts.
  Covers all four source kinds (`inline`, `webhook`, `builtin`, `integration`),
  so the result can be passed straight to `speko.complete({ tools })`.
- `baseURL` is now accepted as an alias for `baseUrl` on the client constructor.
  If both are set, `baseUrl` wins.
- Agent tool methods (`speko.agents.tools.*`) accept an optional trailing
  `AbortSignal` to cancel the in-flight request.
- `integration` tool source support: new `AgentToolSourceIntegration` type, added
  to `AgentToolSourceCreate` and `AgentToolSourceSerialized`. Binds a tool to an
  org-installed Speko app action (e.g. Google Calendar, Slack).
- `AgentToolSourceWebhookUpdate` / `AgentToolSourceUpdate` types: webhook updates
  may now omit `secret` to keep the existing encrypted secret (only supply it to
  rotate). `AgentToolUpdateParams.source` uses the new update union.
- Telephony SDK parity: `phoneNumbers.getKyb/saveKybDraft/submitKyb`,
  `calls.recording`, and `agents.listCalls`, plus public types for KYB,
  call recordings, report finalization, SMS assignment fields, and agent call
  pages.

### Changed

- `PhoneNumberRow.source` now reflects the public API values
  (`managed | sip_trunk`), `PhoneNumberUpdateParams` accepts `null` for clearable
  fields, and `PhoneNumberImportSipTrunkParams` supports both productized SIP
  connection imports and the legacy `sipTrunkId` path.

## [0.2.1] - 2026-04-26

### Added

- `RoutingIntent.region` — optional string forwarded to the gateway as
  `intent.region`. Set when latency to a specific geography matters
  (e.g. `'us-east4'`, `'eu-west1'`); STT/TTS rankings differ per
  region. Omitting it preserves the previous behaviour: the server
  defaults to `'global'`, which surfaces the region-agnostic (batch)
  benchmark rows. Plumbed through `transcribe()`, `synthesize()`, and
  `complete({ intent })`.

## [0.2.0] - 2026-04-26

### Removed

- **BREAKING**: `RoutingIntent.vertical` removed (and the `Vertical`
  union type along with it). The router now ranks on
  `(language, optimizeFor)` only. Callers passing `vertical` will fail
  to type-check; the gateway also rejects the field. Old persisted
  session pipeline configs containing `vertical` are tolerated server-
  side.

## [0.0.3] - 2026-04-13

### Fixed

- Add `typescript` + `@types/node` as devDependencies so the mirror publish build (`npm install --no-save` + `npx tsc`) resolves the real compiler instead of the squatter `tsc@2.0.4` npm package.

## [0.0.2] - 2026-04-13

### Changed

- Package scope renamed from `@speko/sdk` to `@spekoai/sdk`.

### Fixed

- Mirror publish workflow now uses trusted-publisher OIDC (Node 24 / npm 11), omits stale `registry-url`, drops deprecated `baseUrl`, and uses `--generate-notes` for GitHub releases from lightweight mirror tags.
