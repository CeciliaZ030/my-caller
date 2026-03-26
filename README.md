# Maps Call Assistant

Prototype for a workflow like:

1. Search Google Maps for location type `X`
2. Rank results against free-form constraint `Y`
3. Start a phone call workflow for ordinary business questions such as reservations or general availability

This is intentionally a generic business tool. It should not be used to source controlled substances or other regulated inventory.

## What It Includes

- A local Express server with a minimal UI
- Playwright-based Google Maps search and result extraction
- Constraint scoring based on simple phrase and token matches
- Outbound calling scaffold using Twilio Programmable Voice
- OpenAI Realtime voice bridge over WebSockets for the live conversation

## Architecture

- Search: Google Maps is opened with Playwright at `/maps/search/...`, candidate place URLs are collected, and top matches are revisited to extract details such as phone number, address, website, and open/closed text.
- Matching: The constraint text is scored against each place's extracted text so you can say things like `open now`, `takes reservations`, or `patio seating`.
- Calling: Twilio creates the outbound PSTN call. Twilio `<Connect><Stream>` sends call audio over a WebSocket to this server, and the server bridges that audio to the OpenAI Realtime API.

## Setup

```bash
cd /Users/cecilia/vibe-tools/maps-call-assistant
npm install
npx playwright install chromium
cp .env.example .env
```

Required for search only:

- no extra keys beyond normal Google Maps web access

Required for live calls:

- `OPENAI_API_KEY`
- `TWILIO_ACCOUNT_SID`
- either `TWILIO_AUTH_TOKEN` or both `TWILIO_API_KEY_SID` and `TWILIO_API_KEY_SECRET`
- `TWILIO_FROM_NUMBER`
- `PUBLIC_BASE_URL`
- `ENABLE_LIVE_CALLS=true`

`PUBLIC_BASE_URL` must be publicly reachable by Twilio. In local development that usually means an HTTPS tunnel such as ngrok or Cloudflare Tunnel.

## Run

```bash
cd /Users/cecilia/vibe-tools/maps-call-assistant
npm run dev
```

Open [http://localhost:8787](http://localhost:8787).

## Important Limits

- Google Maps markup changes frequently, so the extractor is heuristic and will need maintenance.
- The matcher is keyword-based, not semantic ranking.
- The call bridge is a working scaffold, not a production-grade contact-center stack. You will likely want request signing validation, transcript storage, and stronger interruption handling.
- Live calls are disabled by default to prevent accidental dialing.

## Why Twilio + OpenAI

The current OpenAI voice guidance recommends the Realtime API for speech-to-speech agents and notes that server-side voice agents should generally use WebSockets. The Realtime conversation docs also explicitly mention streaming audio chunks from WebSockets into another source such as a Twilio phone call. Twilio's Media Streams docs support bidirectional `<Connect><Stream>` WebSocket audio and its Calls API supports outbound PSTN dialing.

Sources:

- [OpenAI Voice Agents Guide](https://developers.openai.com/api/docs/guides/voice-agents)
- [OpenAI Realtime Conversations Guide](https://developers.openai.com/api/docs/guides/realtime-conversations)
- [Twilio Call resource](https://www.twilio.com/docs/voice/api/call-resource)
- [Twilio Media Streams overview](https://www.twilio.com/docs/voice/media-streams)
- [Twilio Media Streams WebSocket messages](https://www.twilio.com/docs/voice/media-streams/websocket-messages)
