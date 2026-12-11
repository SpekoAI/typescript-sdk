# Wire fixtures

Copied from the services' own contracts, not written from memory.

- `router.ts` and `relayapi-openapi.json`: SpekoAI/gateway `relayapi/openapi.json` at
  `1343d3d0d4e47f94f43e936efe150da036c9c555`, the contract the router edge serves. The JSON
  file is an unchanged copy. `../wire.spec.ts` validates each router fixture, and each body
  the SDK sends, against it.
- `cell.ts`: SpekoAI/platform-next `apps/server/src` Effect Schemas at
  `241c1940f2cdb3735348ee07f4ff028c819b84f0`. `CELL_SCHEMA_KEYS` names the file and line of
  each schema and copies its field list; `../wire.spec.ts` checks each fixture has exactly
  those keys, and `npm run typecheck:test` checks the SDK types accept the fixtures.

To move to a newer contract, update the copy or the key lists from the new commit, change
the commit constants, and let the tests show what the SDK must change.
