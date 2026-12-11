# Migrating from 0.x to 1.0

1.0 is the SDK for the new Speko platform. It talks to two hosts with one key:

- the **API host** (`baseUrl`, or `SPEKO_API_URL`) for agents, calls, numbers, SMS, WhatsApp, webhooks and the rest of the platform;
- the **router** (`routerUrl`, or `SPEKO_ROUTER_URL`) for `transcribe`, `synthesize`, `complete` and `completeStream`.

1.0 is published under the `next` dist-tag: `npm install @spekoai/sdk@next`.

## Client

| 0.x | 1.0 |
|---|---|
| `new Speko({ apiKey })` used a built-in host | Set both hosts: `new Speko({ apiKey, baseUrl, routerUrl })`, or `SPEKO_API_URL` and `SPEKO_ROUTER_URL`. There are no defaults. A call that needs a missing host throws `SpekoConfigError` naming the option and the variable, and sends nothing |
| Any API key string | The key must start with `sk_speko_`. Another prefix throws `SpekoConfigError` in the constructor. Create a new key in the dashboard |
| Errors `{error, code}` only | `SpekoApiError` also reads the router's `{error: {code, message, hint, retryable, request_id}}`. Router codes are lower case (`insufficient_credit`) and `hint`, `retryable`, `requestId` are set when the router sends them |

The same key goes to both hosts. Nothing is sent to a host you did not set.

## Speech and LLM (router)

Native calls send an `Idempotency-Key`. Reuse `idempotencyKey` for a retry of the same native request. The compatibility file event endpoint has no caller-controlled key, so retrying a lost response can charge for another execution.

| 0.x | 1.0 |
|---|---|
| `transcribe(audio, { language, optimizeFor, region, ... })` took any container | `transcribe(wav, { language, routing })`. Use `options: { keywords, word_timestamps, diarization }` on eligible router models. These need the router release with native file transcription options. Audio must be a PCM16 WAV, at most 7,200 s and 64 MiB. The SDK checks only the RIFF/WAVE signature before upload (`SpekoConfigError`); the router validates the codec. Result: `{ text, segments, words, translation, route, usage }` |
| `transcribeStream(audio, options, signal)` | Pass cancellation in `options.signal`. The file event endpoint yields route, final transcript and completion after processing the file. Compressed input requires a relay with a decoder. The route uses one `language` and omits the legacy regional hint, session ID, confidence and score-run metadata. `keywords` and `wordTimestamps` only produce warnings. Use native `transcribe` for batch keyword bias and word times. |
| `synthesize(text, { language })` returned the provider's native format | `synthesize(text, { audio: { encoding, sample_rate_hz, channels }, voice, language, routing, provider_options })`. `audio` is required and the router returns raw audio in exactly that format. Result: `{ audio, contentType, provider, model, region, requestId, attemptId, characters }` |
| `synthesizeStream(..., signal)` | Pass the same options as `synthesize`, including cancellation as `options.signal`. Await the response and iterate its raw audio chunks. Call `close()` to release an unread response. |
| `agents.tools.listChatTools(agentId)` | Returns router function definitions. Run tool calls in your application and send the results to `complete`. |
| `complete({ messages, intent, tools })` | `complete({ input, max_output_tokens, routing, tools, response_format, temperature, top_p })`. `input` items are `{ type: 'message', role, content: [{ type: 'text', text }] }`, `function_call` and `function_result`. `max_output_tokens` is required. Result: `{ id, route, output, stop_reason, usage }` |
| `completeStream(...)` yielded legacy events | Yields the router's events with `type`: `response.created`, `response.item.added`, `response.text.delta`, `response.function_call_arguments.delta`, `response.item.completed`, `response.completed`. An `error` event throws `SpekoApiError`; a stream that closes without `response.completed` throws `STREAM_TRUNCATED` |
| `intent`, `optimizeFor`, `region`, `constraints` | `routing`: `{ mode: 'auto', objective?, allow_providers?, deny_providers? }` or `{ mode: 'explicit', provider, model }` (or `model: "provider/model"` without `provider`). `mode` is required; an unknown mode or a bare explicit model raises `SpekoConfigError` before the request; the SDK sends only the chosen arm's fields |

## Provider-direct realtime

`speko.realtime.connect({ provider, model, providerToken, instructions, tools, onEvent })`
requests a client-placement plan from the cell. The workspace needs the exact
provider and model in the cell's signed BYOK routes and a Speko API key with
`speko:execute`. Mint `providerToken` in your own provider account. The SDK
sends it only to the selected provider. The default provider is `google`.

| Provider | Transport | PCM16 input | Turn boundary |
| --- | --- | --- | --- |
| `google` | Gemini Live WebSocket | 16 kHz mono | `commit()` ends the input stream |
| `xai` | xAI Realtime WebSocket | 24 kHz mono | Server VAD by default. Set `manualTurns: true` to control turns with `commit()` |
| `openai` | OpenAI Realtime WebRTC | 24 kHz mono | `commit()` follows PCM input on the ordered WebRTC data channel |

`openai` requires browser WebRTC and Web Audio. Mint its ephemeral client
secret with the same exact model ID configured as the cell plan. Use the
versioned ID if OpenAI reports a concrete snapshot for an alias. PCM output from its
remote track arrives through `onEvent` as base64 `response.output_audio.delta`
frames. `onEvent` also receives `close` when either transport disconnects.
Use `sendToolResult` for provider tool calls and `close` when finished.

For browser use, call `speko.realtime.createPlan({ provider, model })` on your
backend and pass the short-lived result, cell origin, and ephemeral provider
token to `RealtimeSession.open(plan, apiOrigin, { providerToken, ...options })`.
Keep the Speko and provider API keys on your backend. BYOK browser sessions
send lifecycle events only if you set `reportLifecycle: true` and the cell
operator allows the exact browser origin.

Managed direct admission is available only for Gemini Live. Omit
`providerToken` in `connect`, or set `credentialSource: 'managed'` in
`createPlan` and open the plan without a provider token. Managed sessions send
cumulative connected time and a final report capped at the plan's authorized
duration. Managed browser sessions require the signed origin.

## Removed

| 0.x | Replacement |
|---|---|
| `toChatTool` | Pass `FunctionTool[]` (`{ name, description, parameters }`) to `complete`. `agents.tools.listChatTools` returns these definitions. |

## Platform resources (API host)

| 0.x | 1.0 |
|---|---|
| `sessions.stream(sessionId)` | `sessions.stream(sessionId)` delivers status, transcript turns and end. Use workspace webhooks for call events. |
| `calls.get(id)` returned the call with transcript and cost | Returns `Call`: `{ id, sessionId, direction, agentId, status, createdAt, endedAt, legs }`. Read the transcript with `sessions.transcript(call.sessionId)`, the report with `calls.report(id)`, the recording with `calls.recording(id)` |
| `calls.events(id)` | Each event is `{ legId, source, type, occurredAt, applied }` |
| `calls.report(id)` | Snake-case report with `call_id`, `outcome_label`, `criteria_results`; no cost or contact fields |
| `calls.finalizeReport(id, params)` | `finalizeReport(id)`: the report, or `{ session_id, status: 'pending', available_at }` while it is built |
| `calls.blindTransfer` returned a transfer | Returns the `Call` |
| `warmTransfer`, `completeWarmTransfer(id, transferId, params)`, `cancelWarmTransfer` | Return `WarmTransfer` (camelCase). `completeWarmTransfer` takes no params. `participantIdentity` and `outboundTrunkId` are gone |
| `callbacks.list({ sourceSessionId })` sent `source_session_id` | Sends `sourceSessionId`; rows are camelCase `ScheduledCallback` |
| `voice.dial` returned `callControlId` | Returns `{ sessionId, callId, roomName, status, to, from }`. `calls.end` takes the `sessionId`; the telephony `callId` answers 404 there. `intent.region` is gone: remove it, the cell refuses the extra key |
| `voice.dial({ runMode: 's2s' })` was refused | Works. The call is refused with `REALTIME_UNAVAILABLE` while no worker runs realtime, `HANDOFF_UNAVAILABLE` with `handoff`, `CALL_BEHAVIOR_UNSUPPORTED` with answering-machine settings it cannot honour, and `FISH_LIVE3_PHONE_UNSUPPORTED` on a Fish Live 3 agent. A call lasts at most 3,600 s |
| `phoneNumbers.list/get/update` | The new number row: no `source`, SIP or SMS fields; `setupStatus`, `monthlyPriceMicroUsd`, nullable `nextChargeAt` |
| `phoneNumbers.searchAvailable` | `{ e164, country, locality, region, setupPriceMicroUsd, monthlyPriceMicroUsd, aboveStandardPrice, warm }`. Prices are micro-USD **strings** (`'1000000'` is $1). Adds `contains` |
| `phoneNumbers.create(params)` returned the number | Returns a `PhoneNumberOrder` (`pending`, `completed` or `failed`). Pass `expectedSetupPriceMicroUsd` and `expectedMonthlyPriceMicroUsd` from the search result (a quote above them is refused with HTTP 409 before any order exists), and `{ idempotencyKey }`, minted once per intended order, so a retry cannot buy twice. Follow a pending order with `getOrder(id)`; `listOrders()` lists them |
| `phoneNumbers.importSipTrunk` | `importNumber({ e164, agentId })` returns a `PbxNumber` |
| `phoneNumbers.getKyb` | No `prefill`; adds `submissionMode`, `complianceHold`, `declarationPrefill` |
| `usage.get` | `minutesCost`, `addOnCost`, `minutesBilledSeconds` and each breakdown line’s `chargeKind` are available when the cell returns them. |
| `whatsapp.connect({ accessToken, appSecret, phoneNumberId, agentId })` returned the webhook URL | `connect({ accessToken, phoneNumberId, agentId })` returns `{ id, number }`; there is no webhook to set. `disconnect` returns `{ id, revokedAt }` |
