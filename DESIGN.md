# Maps Call Assistant — Design Document

## Overview

A voice-enabled business discovery and inquiry system. It searches Google Maps for businesses via Playwright automation, ranks them against user constraints, and enables automated phone calls using OpenAI's Realtime voice API bridged through Twilio Media Streams.

---

## Architecture Diagram

```mermaid
graph TB
    subgraph Client["Browser (public/index.html)"]
        UI[Web UI — Vanilla JS SPA]
        KB[Kanban Board]
        SF[Search Form]
        CF[Call Form]
    end

    subgraph Server["Express Server (server.ts)"]
        direction TB
        H[GET /health]
        SS[GET /api/search/stream — SSE]
        SP[POST /api/search]
        CP[POST /api/calls]
        TW[ALL /twiml/outbound — TwiML]
        WS[WSS /twilio-media — WebSocket]
    end

    subgraph Search["Search Pipeline"]
        GMS[GoogleMapsSearchService]
        PW[Playwright — Chromium]
        EX[DOM Extraction]
        FC[filterConstraints — Scoring]
    end

    subgraph Call["Calling Pipeline"]
        BR[TwilioOpenAIBridge]
        PM[callPrompt — Instruction Builder]
        SM[Session Store — In-Memory Map]
    end

    subgraph External["External Services"]
        GM[Google Maps Web]
        TL[Twilio Calls API]
        TMS[Twilio Media Streams]
        OAI[OpenAI Realtime API]
    end

    SF -->|SSE| SS
    CF -->|POST| CP
    SS --> GMS
    SP --> GMS
    GMS --> PW
    PW --> GM
    PW --> EX
    EX --> FC
    FC -->|"PlaceResult[]"| SS
    SS -->|SSE events| KB

    CP --> BR
    BR --> SM
    BR -->|calls.create| TL
    TL -->|fetches TwiML| TW
    TW -->|Stream directive| TMS
    TMS -->|WebSocket| WS
    WS --> BR
    BR --> PM
    BR <-->|audio relay| OAI
    BR <-->|audio relay| TMS
```

---

## Component Diagram

```mermaid
graph LR
    subgraph types.ts
        SI[SearchInput]
        PC[PlaceCandidate]
        PR[PlaceResult]
        CR[CallRequest]
        SCS[StoredCallSession]
    end

    subgraph config.ts
        CFG[Config Object]
        ENV[env / bool / number helpers]
        ASI[assertSearchInput]
    end

    subgraph googleMapsSearch.ts
        SEARCH[search]
        EXTRACT_C[extractCandidates]
        EXTRACT_D[extractDetails]
    end

    subgraph filterConstraints.ts
        SCORE[scoreConstraint]
    end

    subgraph callPrompt.ts
        BUILD[buildCallInstructions]
    end

    subgraph twilioOpenAIBridge.ts
        CPC[canPlaceCalls]
        COC[createOutboundCall]
        HMS[handleMediaStream]
        ATT[attach]
    end

    subgraph server.ts
        APP[Express App]
    end

    APP --> SEARCH
    APP --> COC
    SEARCH --> EXTRACT_C
    SEARCH --> EXTRACT_D
    EXTRACT_D --> SCORE
    COC --> BUILD
    HMS --> BUILD
```

---

## Sequence Diagram — Search Flow

```mermaid
sequenceDiagram
    actor User
    participant Browser
    participant Server as Express Server
    participant GMS as GoogleMapsSearchService
    participant PW as Playwright (Chromium)
    participant GMaps as Google Maps Web

    User->>Browser: Fill search form (query, near, constraint)
    Browser->>Server: GET /api/search/stream?query=...&near=...
    activate Server
    Server->>GMS: search(input, { onTrace })
    activate GMS

    GMS->>PW: launch Chromium
    PW->>GMaps: navigate to maps/search/{query}+near+{near}
    GMaps-->>PW: page loaded

    Server-->>Browser: SSE trace: "Navigating to Google Maps…"

    loop Scroll 5 times
        PW->>GMaps: scroll feed 2200px
        GMaps-->>PW: more results loaded
    end

    PW->>PW: extractCandidates() — DOM query a[href*="/maps/place/"]
    PW-->>GMS: PlaceCandidate[] (up to limit × 3)

    Server-->>Browser: SSE trace: "Found N candidates"

    loop For each candidate
        GMS->>PW: open detail page
        PW->>GMaps: navigate to place href
        GMaps-->>PW: detail page loaded
        PW->>PW: extractDetails() — scrape name, phone, address, etc.
        PW-->>GMS: raw PlaceResult
        GMS->>GMS: scoreConstraint(place, constraint)
        GMS-->>GMS: { matched, score, reasons }
        Server-->>Browser: SSE trace: "Inspected: {name}"
    end

    GMS->>GMS: sort by matched desc, matchScore desc
    GMS->>GMS: slice to limit
    GMS-->>Server: PlaceResult[]
    deactivate GMS

    Server-->>Browser: SSE event "result" { results }
    Server-->>Browser: SSE event "done"
    deactivate Server

    Browser->>Browser: Render results on Kanban board
```

---

## Sequence Diagram — Calling Flow

```mermaid
sequenceDiagram
    actor User
    participant Browser
    participant Server as Express Server
    participant Bridge as TwilioOpenAIBridge
    participant Twilio as Twilio API
    participant TMS as Twilio Media Streams
    participant OAI as OpenAI Realtime API
    participant Biz as Business Phone

    User->>Browser: Click "Use For Call" → fill call form → submit
    Browser->>Server: POST /api/calls { placeName, phone, goal, constraint }
    activate Server
    Server->>Bridge: createOutboundCall(request)
    activate Bridge

    Bridge->>Bridge: Generate UUID sessionId
    Bridge->>Bridge: Store session in memory Map
    Bridge->>Twilio: calls.create({ to: phone, from: FROM_NUMBER, url: twimlUrl })
    Twilio-->>Bridge: { callSid }
    Bridge-->>Server: { sessionId, callSid }
    deactivate Bridge
    Server-->>Browser: 200 { sessionId, callSid }
    deactivate Server

    Note over Twilio,Biz: Twilio dials the business

    Twilio->>Server: GET /twiml/outbound?sessionId=UUID
    Server-->>Twilio: TwiML: <Say> + <Connect><Stream url="wss://.../twilio-media">

    Twilio->>Biz: Ring → "Please wait while I connect the assistant."

    Twilio->>Bridge: WebSocket connect to /twilio-media
    activate Bridge
    Twilio->>Bridge: { event: "start", streamSid, customParameters: { sessionId } }

    Bridge->>Bridge: Look up session from Map
    Bridge->>Bridge: buildCallInstructions(session)
    Bridge->>OAI: WebSocket connect wss://api.openai.com/v1/realtime
    activate OAI
    Bridge->>OAI: session.update { instructions, voice, audio_format: g711_ulaw }
    OAI-->>Bridge: session.updated
    Bridge->>OAI: response.create (start the conversation)

    loop Audio Bridge — bidirectional
        Biz->>Twilio: Speak (analog audio)
        Twilio->>Bridge: { event: "media", payload: base64 g711_ulaw }
        Bridge->>OAI: input_audio_buffer.append { audio: base64 }

        OAI->>OAI: Process speech → generate response

        OAI->>Bridge: response.output_audio.delta { delta: base64 }
        Bridge->>Twilio: { event: "media", streamSid, media: { payload } }
        Twilio->>Biz: Play audio through phone

        opt Interruption detected
            OAI->>Bridge: input_audio_buffer.speech_started
            Bridge->>Twilio: { event: "clear", streamSid }
            Note over Twilio: Stop playing pending audio
        end
    end

    Biz->>Twilio: Hang up
    Twilio->>Bridge: { event: "stop" }
    Bridge->>OAI: close WebSocket
    deactivate OAI
    Bridge->>Bridge: Close Twilio WebSocket
    deactivate Bridge
```

---

## Constraint Scoring Algorithm

```mermaid
flowchart TD
    A[Input: PlaceResult + constraint string] --> B{constraint provided?}
    B -->|No| Z[Return matched=false, score=0]
    B -->|Yes| C[Build haystack from place fields]

    C --> D[Check phrase rules]
    D --> D1["'open now' → +4"]
    D --> D2["'takes reservations' → +4"]
    D --> D3["'delivery'/'pickup'/'takeout' → +2"]
    D --> D4["'24 hours' → +3"]

    C --> E[Check token rules]
    E --> E1[Tokenize constraint, skip stop words]
    E1 --> E2[Each token found in haystack → +1]

    C --> F{constraint has 'open now'?}
    F -->|Yes| G{openStatus contains 'open'?}
    G -->|Yes| H[+2 bonus]
    G -->|No| I[-2 penalty]

    D1 & D2 & D3 & D4 & E2 & H & I --> J[Sum all scores]
    J --> K{score > 0?}
    K -->|Yes| L[matched = true]
    K -->|No| M[matched = false]
    L & M --> N["Return { matched, score, reasons }"]
```

---

## Data Flow Summary

```mermaid
flowchart LR
    subgraph Input
        Q[Query + Location + Constraint]
    end

    subgraph SearchPipeline
        PW[Playwright Scraper] --> CAND[Candidates]
        CAND --> DET[Detail Extraction]
        DET --> SCORE[Constraint Scoring]
        SCORE --> SORT[Sort & Limit]
    end

    subgraph Presentation
        BOARD[Kanban Board]
    end

    subgraph CallPipeline
        SESS[Session Store]
        TWILIO[Twilio Call]
        AUDIO[Audio Bridge]
        OPENAI[OpenAI Voice]
    end

    Q --> PW
    SORT --> BOARD
    BOARD -->|"Use For Call"| SESS
    SESS --> TWILIO
    TWILIO --> AUDIO
    AUDIO <--> OPENAI
```

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Vanilla JS SPA, SSE for streaming |
| Server | Express 5, Node.js (ES2022) |
| Web Scraping | Playwright (Chromium) |
| Voice Calls | Twilio Calls API + Media Streams |
| AI Voice | OpenAI Realtime API (g711_ulaw codec) |
| Transport | HTTP, SSE, WebSocket |
| State | In-memory Map (ephemeral sessions) |
