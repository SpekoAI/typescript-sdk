# Contributing to `@spekoai/sdk`

Thanks for your interest in contributing! PRs and issues are welcome on this
repository.

## How contributions flow

The 1.x SDK lives on the `next` branch: open PRs against `next`. `main` still
carries the 0.x releases. A `v*` tag on `next` publishes under the npm
dist-tag `next`.

## Local development

```bash
git clone https://github.com/SpekoAI/typescript-sdk.git
cd typescript-sdk
npm install
npx tsc -p tsconfig.publish.json
npm test
```

## Style

- Write conventional commit messages (`feat:`, `fix:`, `docs:`, `chore:`).
- Prefer small, focused PRs.
- Add tests for new behavior.
