import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import twilio from "twilio";
import { config, assertSearchInput } from "./config.js";
import { GoogleMapsSearchService } from "./googleMapsSearch.js";
import { TwilioOpenAIBridge } from "./twilioOpenAIBridge.js";
import type { CallRequest, SearchInput } from "./types.js";

const app = express();
const server = http.createServer(app);
const mapsSearch = new GoogleMapsSearchService();
const callBridge = new TwilioOpenAIBridge();
callBridge.attach(server);

const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const publicDir = path.resolve(currentDir, "../public");

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));
app.use(express.static(publicDir));

app.get("/health", (_request, response) => {
  response.json({
    ok: true,
    liveCallingEnabled: callBridge.canPlaceCalls()
  });
});

function parseSearchInput(source: Record<string, unknown>): SearchInput {
  const { query, near } = assertSearchInput(source.query, source.near);
  return {
    query,
    near,
    constraint: typeof source.constraint === "string" ? source.constraint.trim() : undefined,
    limit: typeof source.limit === "number" ? source.limit : Number(source.limit) || 5
  };
}

app.post("/api/search", async (request, response) => {
  try {
    const input = parseSearchInput(request.body as Record<string, unknown>);

    const results = await mapsSearch.search(input);
    response.json({
      query: `${input.query} near ${input.near}`,
      results
    });
  } catch (error) {
    response.status(400).json({
      error: error instanceof Error ? error.message : "Search failed."
    });
  }
});

app.get("/api/search/stream", async (request, response) => {
  response.setHeader("Content-Type", "text/event-stream");
  response.setHeader("Cache-Control", "no-cache, no-transform");
  response.setHeader("Connection", "keep-alive");
  response.flushHeaders();

  const send = (event: string, payload: unknown) => {
    response.write(`event: ${event}\n`);
    response.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    const input = parseSearchInput(request.query as Record<string, unknown>);
    send("trace", { message: `Starting search for ${input.query} near ${input.near}` });

    const results = await mapsSearch.search(input, {
      onTrace: (message) => send("trace", { message })
    });

    send("result", {
      query: `${input.query} near ${input.near}`,
      results
    });
    send("done", { ok: true });
  } catch (error) {
    send("search-error", {
      error: error instanceof Error ? error.message : "Search failed."
    });
  } finally {
    response.end();
  }
});

app.post("/api/calls", async (request, response) => {
  try {
    const payload: CallRequest = {
      placeName: String(request.body.placeName ?? "").trim(),
      placePhoneNumber: String(request.body.placePhoneNumber ?? "").trim(),
      goal: request.body.goal === "reservation" || request.body.goal === "availability" ? request.body.goal : "custom",
      userConstraint: String(request.body.userConstraint ?? "").trim(),
      notes: String(request.body.notes ?? "").trim() || undefined
    };

    if (!payload.placeName || !payload.placePhoneNumber || !payload.userConstraint) {
      throw new Error("placeName, placePhoneNumber, and userConstraint are required.");
    }

    const result = await callBridge.createOutboundCall(payload);
    response.json(result);
  } catch (error) {
    response.status(400).json({
      error: error instanceof Error ? error.message : "Call creation failed."
    });
  }
});

app.all("/twiml/outbound", (request, response) => {
  const sessionId =
    typeof request.query.sessionId === "string"
      ? request.query.sessionId
      : typeof request.body.sessionId === "string"
        ? request.body.sessionId
        : undefined;
  if (!sessionId) {
    response.status(400).send("Missing sessionId");
    return;
  }

  const twiml = new twilio.twiml.VoiceResponse();
  twiml.say("Please wait while I connect the assistant.");
  const connect = twiml.connect();
  const stream = connect.stream({
    url: callBridge.mediaStreamUrl()
  });
  stream.parameter({
    name: "sessionId",
    value: sessionId
  });

  response.type("text/xml").send(twiml.toString());
});

app.get(/.*/, (_request, response) => {
  response.sendFile(path.join(publicDir, "index.html"));
});

server.listen(config.port, () => {
  console.log(`maps-call-assistant listening on http://localhost:${config.port}`);
});
