<img src="docs/assets/icon.svg" width="64" height="64" alt="">

# @dorsk/hmm

Feedback panel for Svelte 5 apps built on tsumikit: pick an element, comment, attach a screenshot, review, send.

[![npm](https://img.shields.io/npm/v/@dorsk/hmm)](https://www.npmjs.com/package/@dorsk/hmm)
[![CI](https://github.com/DorskFR/hmm/actions/workflows/ci.yml/badge.svg)](https://github.com/DorskFR/hmm/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@dorsk/hmm)](LICENSE)

![The panel open on a demo page, with a selected element and a screenshot](docs/widget.png)

The panel is made of tsumikit components and follows the theme of the host app. Reports are posted to an endpoint the app owns; nothing leaves the page before the review screen.

## Install

```sh
npm install @dorsk/hmm
```

Peer dependencies: `svelte` ^5 and `@dorsk/tsumikit` >=0.82.0 <1, with tsumikit's stylesheet loaded.

## Quick start

```svelte
<script lang="ts">
	import { Hmm } from '@dorsk/hmm';
</script>

<Hmm
	projectKey="my-app"
	endpoint="https://feedback.example.com"
	context={() => ({ appVersion: '1.4.2', route: 'home' })}
/>
```

A "hmm?" pill appears in the bottom-right corner. An empty `endpoint` turns the panel off.

Without Svelte or tsumikit, one script:

```html
<script src="https://cdn.jsdelivr.net/npm/@dorsk/hmm/dist/standalone/hmm.js"></script>
<script>
	Hmm.init({ projectKey: 'my-app', endpoint: 'https://feedback.example.com' });
</script>
```

## Configuration

| Prop | Purpose |
|---|---|
| `projectKey` | Required. Public identifier sent with every report |
| `endpoint` | Base URL of the ingest server. Required unless `transport` is set |
| `transport` | Replaces the HTTP POST |
| `context` | Extra data added to every report |
| `launcher` | Floating, edge tab or corner bubble; `false` for a custom trigger |
| `labels` | Override any text; `LABELS_FR` is exported |

Reports are `POST <endpoint>/v1/reports` with an `x-hmm-key` header; the envelope is described by [`schema/envelope.v1.json`](schema/envelope.v1.json).

Full reference: [docs/reference.md](docs/reference.md) (launchers, props, styling, test hooks, envelope, HTTP contract, privacy).

## Limitations

- Screenshots are rendered from the DOM; cross-origin images without CORS and `<video>` come out blank.
- Elements inside iframes or closed shadow roots cannot be selected.

## Development

```sh
npm install
npm run demo     # demo shop on http://localhost:4188
npm test         # unit and Chromium browser tests
```

## License

[MIT](LICENSE)
