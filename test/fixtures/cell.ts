// Wire fixtures for the cell API. Each object follows the Effect Schema named
// beside it, read at SpekoAI/platform-next commit 241c1940. `CELL_SCHEMA_KEYS`
// copies each schema's field list from that source, and test/wire.spec.ts
// checks every fixture has exactly those keys. `satisfies` checks the SDK's
// types accept them (`npm run typecheck:test`).
import type {
  Call,
  CallEvent,
  CallReport,
  CallReportPending,
  EndCallResult,
  PbxNumber,
  PhoneNumberKybOverview,
  PhoneNumberOrder,
  PhoneNumberRow,
  AvailablePhoneNumber,
  ScheduledCallback,
  UsageSummary,
  VoiceDialResult,
  WarmTransfer,
  WhatsAppConnection,
  WhatsAppDisconnectResult,
} from '../../src/index.js';

export const CELL_SOURCE_COMMIT = '241c1940f2cdb3735348ee07f4ff028c819b84f0';

export const CELL_SCHEMA_KEYS = {
  Leg: { source: 'platform-next@241c1940 apps/server/src/http/telephony.ts:18', keys: ['id', 'direction', 'role', 'status', 'to', 'from', 'transport', 'capabilityRevision', 'answeredAt', 'endedAt', 'endReason', 'billableSeconds', 'chargeMicroUsd'] },
  Call: { source: 'platform-next@241c1940 apps/server/src/http/telephony.ts:20', keys: ['id', 'sessionId', 'direction', 'agentId', 'status', 'createdAt', 'endedAt', 'legs'] },
  Transfer: { source: 'platform-next@241c1940 apps/server/src/http/telephony.ts:23', keys: ['id', 'callId', 'mode', 'to', 'status', 'answeredAt', 'bridgedAt', 'endedAt', 'endReason', 'createdAt', 'metadata', 'nextTransferId', 'fallback'] },
  PhoneSession: { source: 'platform-next@241c1940 apps/server/src/http/telephony.ts:28', keys: ['sessionId', 'callId', 'roomName', 'status', 'to', 'from'] },
  CallEvent: { source: 'platform-next@241c1940 apps/server/src/http/telephony.ts:29', keys: ['legId', 'source', 'type', 'occurredAt', 'applied'] },
  CallbackWire: { source: 'platform-next@241c1940 apps/server/src/telephony/callbacks.ts:36', keys: ['id', 'sourceSessionId', 'createdSessionId', 'agentId', 'to', 'from', 'scheduledAt', 'status', 'reason', 'instructions', 'summary', 'failureCause', 'attemptedAt', 'dispatchedAt', 'cancelledAt', 'createdAt', 'updatedAt'] },
  CallReportWire: { source: 'platform-next@241c1940 apps/server/src/sessions/call-report.ts:9', keys: ['call_id', 'session_id', 'summary', 'outcome', 'outcome_label', 'analysis_status', 'structured_data', 'custom_data', 'criteria_results', 'transcript', 'created_at'] },
  CallReportPendingWire: { source: 'platform-next@241c1940 apps/server/src/sessions/call-report.ts:11', keys: ['session_id', 'status', 'available_at'] },
  SessionEndWire: { source: 'platform-next@241c1940 apps/server/src/sessions/end-contracts.ts:3', keys: ['ok', 'status', 'ended_at'] },
  SetupStatus: { source: 'platform-next@241c1940 apps/server/src/telephony/numbers.ts:43', keys: ['status', 'inboundReady', 'outboundReady', 'agentReady', 'issues'] },
  PhoneNumberWire: { source: 'platform-next@241c1940 apps/server/src/telephony/numbers.ts:44', keys: ['id', 'organizationId', 'e164', 'direction', 'agentId', 'routeToBrokerId', 'label', 'voicemailGreeting', 'callerName', 'callerNamePending', 'callerNameError', 'setupStatus', 'suspendedAt', 'complianceSuspendedAt', 'suspensionReason', 'monthlyPriceMicroUsd', 'nextChargeAt', 'releaseAfter', 'createdAt', 'updatedAt'] },
  AvailableNumberWire: { source: 'platform-next@241c1940 apps/server/src/telephony/numbers.ts:94', keys: ['e164', 'country', 'locality', 'region', 'setupPriceMicroUsd', 'monthlyPriceMicroUsd', 'aboveStandardPrice', 'warm'] },
  NumberOrderWire: { source: 'platform-next@241c1940 apps/server/src/telephony/numbers.ts:107', keys: ['id', 'status', 'e164', 'setupPriceMicroUsd', 'monthlyPriceMicroUsd', 'phoneNumberId', 'failureReason', 'createdAt', 'completedAt'] },
  Attestation: { source: 'platform-next@241c1940 apps/server/src/telephony/numbers.ts:125', keys: ['version', 'text', 'termsVersion'] },
  KybOverview: { source: 'platform-next@241c1940 apps/server/src/telephony/numbers.ts:131', keys: ['status', 'submissionMode', 'submission', 'declarationPrefill', 'requiredAttestation', 'attestationRequired', 'complianceAccess', 'complianceHold'] },
  PbxNumberWire: { source: 'platform-next@241c1940 apps/server/src/telephony/pbx-trunk.ts:212', keys: ['id', 'e164', 'agentId', 'routeToBrokerId', 'verified', 'verification'] },
  Usage: { source: 'platform-next@241c1940 apps/server/src/domain/contracts.ts:28', keys: ['totalSessions', 'totalMinutes', 'totalCost', 'breakdown', 'balanceUsd', 'currency'] },
  UsageBreakdown: { source: 'platform-next@241c1940 apps/server/src/domain/contracts.ts:30', keys: ['provider', 'metric', 'keySource', 'quantity', 'cost'] },
  WhatsAppNumberWire: { source: 'platform-next@241c1940 apps/server/src/whatsapp/service.ts:42', keys: ['id', 'phoneNumberId', 'e164', 'displayName', 'agentId', 'status', 'callingStatus', 'callingStatusCheckedAt', 'connection', 'createdAt'] },
  ConnectionWire: { source: 'platform-next@241c1940 apps/server/src/whatsapp/service.ts:46', keys: ['id', 'number'] },
  DisconnectWire: { source: 'platform-next@241c1940 apps/server/src/whatsapp/service.ts:48', keys: ['id', 'revokedAt'] },
} as const;

const T = '2026-12-03T10:00:00.000Z';
const SESSION = '6f1c2a9e-1d3b-4c5e-9f70-0a1b2c3d4e5f';

export const callLeg = {
  id: 'leg_1', direction: 'outbound', role: 'primary', status: 'answered', to: '+12015551234',
  from: '+14155550100', transport: 'telnyx-sip-edge', capabilityRevision: '1', answeredAt: T,
  endedAt: null, endReason: null, billableSeconds: null, chargeMicroUsd: null,
} satisfies Call['legs'][number];

export const call = {
  id: 'call_1', sessionId: SESSION, direction: 'outbound', agentId: 'agent_1', status: 'active',
  createdAt: T, endedAt: null, legs: [callLeg],
} satisfies Call;

export const warmTransfer = {
  id: 'transfer_1', callId: 'call_1', mode: 'warm', to: '+12015550199', status: 'dialing',
  answeredAt: null, bridgedAt: null, endedAt: null, endReason: null, createdAt: T,
  metadata: { ticket: 'T-1' }, nextTransferId: null, fallback: null,
} satisfies WarmTransfer;

export const phoneSession = {
  sessionId: SESSION, callId: 'call_1', roomName: SESSION, status: 'dialing',
  to: '+12015551234', from: '+14155550100',
} satisfies VoiceDialResult;

export const callEvent = {
  legId: 'leg_1', source: 'carrier', type: 'call.answered', occurredAt: T, applied: true,
} satisfies CallEvent;

export const callback = {
  id: 'cb_1', sourceSessionId: SESSION, createdSessionId: null, agentId: 'agent_1',
  to: '+12015551234', from: '+14155550100', scheduledAt: T, status: 'scheduled',
  reason: 'Asked to be called back', instructions: null, summary: null, failureCause: null,
  attemptedAt: null, dispatchedAt: null, cancelledAt: null, createdAt: T, updatedAt: T,
} satisfies ScheduledCallback;

export const callReport = {
  call_id: 'call_1', session_id: SESSION, summary: 'Booked a table for two.', outcome: 'completed',
  outcome_label: null, analysis_status: 'completed', structured_data: { custom_data: {} },
  custom_data: {}, criteria_results: null, transcript: { entries: [] }, created_at: T,
} satisfies CallReport;

export const callReportPending = {
  session_id: SESSION, status: 'pending', available_at: T,
} satisfies CallReportPending;

export const sessionEnd = { ok: true, status: 'ended', ended_at: null } satisfies EndCallResult;

export const phoneNumber = {
  id: 'pn_1', organizationId: 'org_1', e164: '+14155550100', direction: 'both', agentId: 'agent_1',
  routeToBrokerId: null, label: 'Sales', voicemailGreeting: null, callerName: null,
  callerNamePending: false, callerNameError: null,
  setupStatus: { status: 'ready', inboundReady: true, outboundReady: true, agentReady: true, issues: [] },
  suspendedAt: null, complianceSuspendedAt: null, suspensionReason: null,
  monthlyPriceMicroUsd: '2000000', nextChargeAt: null, releaseAfter: null, createdAt: T, updatedAt: T,
} satisfies PhoneNumberRow;

export const availableNumber = {
  e164: '+14155550123', country: 'US', locality: 'San Francisco', region: 'CA',
  setupPriceMicroUsd: '1000000', monthlyPriceMicroUsd: '2000000', aboveStandardPrice: false, warm: true,
} satisfies AvailablePhoneNumber;

export const pendingOrder = {
  id: 'order_1', status: 'pending', e164: '+14155550123', setupPriceMicroUsd: '1000000',
  monthlyPriceMicroUsd: '2000000', phoneNumberId: null, failureReason: null, createdAt: T, completedAt: null,
} satisfies PhoneNumberOrder;

export const completedOrder = {
  ...pendingOrder, status: 'completed', phoneNumberId: 'pn_2', completedAt: T,
} satisfies PhoneNumberOrder;

export const kybOverview = {
  status: 'missing', submissionMode: 'manual', submission: null,
  declarationPrefill: { businessName: 'Acme', useCase: 'Customer support calls' },
  requiredAttestation: { version: '2026-10', text: 'I confirm…', termsVersion: '2026-10' },
  attestationRequired: true, complianceAccess: 'awaiting_attestation', complianceHold: null,
} satisfies PhoneNumberKybOverview;

export const pbxNumber = {
  id: 'pbx_1', e164: '+442071234567', agentId: 'agent_1', routeToBrokerId: null, verified: false,
  verification: { expiresAt: T, attemptsLeft: 3 },
} satisfies PbxNumber;

export const usage = {
  totalSessions: 3, totalMinutes: 12.5, totalCost: 1.25,
  breakdown: [{ provider: 'deepgram', metric: 'stt_seconds', keySource: 'MANAGED', quantity: 750, cost: 0.25 }],
  balanceUsd: 48.75, currency: 'USD',
} satisfies UsageSummary;

export const whatsappNumber = {
  id: 'wa_1', phoneNumberId: '123456789012345', e164: '+14155550111', displayName: 'Acme',
  agentId: 'agent_1', status: 'staged', callingStatus: 'enabled', callingStatusCheckedAt: T,
  connection: { id: 'conn_1' }, createdAt: T,
} satisfies WhatsAppConnection['number'];

export const whatsappConnection = { id: 'conn_1', number: whatsappNumber } satisfies WhatsAppConnection;

export const whatsappDisconnect = { id: 'conn_1', revokedAt: T } satisfies WhatsAppDisconnectResult;
