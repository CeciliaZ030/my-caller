import crypto from "node:crypto";
import type { Server } from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import twilio from "twilio";
import { buildCallInstructions } from "./callPrompt.js";
import { config } from "./config.js";
import type { CallRequest, StoredCallSession } from "./types.js";

const VALID_VOICES = new Set([
  "alloy", "ash", "ballad", "coral", "echo", "fable", "marin", "sage", "shimmer", "verse"
]);

type RealtimeEvent = {
  type: string;
  delta?: string;
  error?: { message?: string; type?: string };
  session?: Record<string, unknown>;
  [key: string]: unknown;
};

function websocketBaseUrl(url: string): string {
  if (url.startsWith("https://")) {
    return `wss://${url.slice("https://".length)}`;
  }

  if (url.startsWith("http://")) {
    return `ws://${url.slice("http://".length)}`;
  }

  return url;
}

export class TwilioOpenAIBridge {
  private readonly sessions = new Map<string, StoredCallSession>();
  private readonly wsServer = new WebSocketServer({ noServer: true });
  private readonly twilioClient = (() => {
    if (!config.twilioAccountSid) {
      return undefined;
    }

    if (config.twilioApiKeySid && config.twilioApiKeySecret) {
      return twilio(config.twilioApiKeySid, config.twilioApiKeySecret, {
        accountSid: config.twilioAccountSid
      });
    }

    if (config.twilioAuthToken) {
      return twilio(config.twilioAccountSid, config.twilioAuthToken);
    }

    return undefined;
  })();

  constructor() {
    this.wsServer.on("connection", (socket, request) => {
      const requestUrl = new URL(request.url ?? "/", "http://localhost");

      const incomingSessionId = requestUrl.searchParams.get("sessionId") ?? undefined;
      console.log("[twilio-media] incoming websocket", {
        pathname: requestUrl.pathname,
        sessionId: incomingSessionId,
        hasSession: Boolean(incomingSessionId && this.sessions.has(incomingSessionId))
      });
      this.handleMediaStream(socket, incomingSessionId);
    });
  }

  attach(server: Server): void {
    server.on("upgrade", (request, socket, head) => {
      const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
      if (pathname !== "/twilio-media") {
        return;
      }

      console.log("[twilio-media] upgrade request", {
        url: request.url,
        pathname
      });

      this.wsServer.handleUpgrade(request, socket, head, (ws) => {
        this.wsServer.emit("connection", ws, request);
      });
    });
  }

  canPlaceCalls(): boolean {
    const hasTwilioAuth = Boolean(
      (config.twilioApiKeySid && config.twilioApiKeySecret) || config.twilioAuthToken
    );

    return Boolean(
      config.enableLiveCalls &&
        config.openAiApiKey &&
        config.twilioAccountSid &&
        hasTwilioAuth &&
        config.twilioFromNumber &&
        config.publicBaseUrl
    );
  }

  async createOutboundCall(request: CallRequest): Promise<{ sessionId: string; callSid: string }> {
    if (!this.canPlaceCalls() || !this.twilioClient) {
      throw new Error("Live calling is disabled or missing required environment variables.");
    }

    const sessionId = crypto.randomUUID();
    this.sessions.set(sessionId, {
      ...request,
      id: sessionId,
      createdAt: new Date().toISOString()
    });

    console.log("[twilio-call] stored session", {
      sessionId,
      placeName: request.placeName,
      placePhoneNumber: request.placePhoneNumber
    });

    const twimlUrl = `${config.publicBaseUrl}/twiml/outbound?sessionId=${encodeURIComponent(sessionId)}`;
    const call = await this.twilioClient.calls.create({
      to: request.placePhoneNumber,
      from: config.twilioFromNumber!,
      url: twimlUrl
    });

    console.log("[twilio-call] outbound call created", {
      sessionId,
      callSid: call.sid,
      twimlUrl
    });

    return {
      sessionId,
      callSid: call.sid
    };
  }

  private handleMediaStream(twilioSocket: WebSocket, initialSessionId?: string): void {
    let streamSid = "";
    let sessionId = initialSessionId ?? "";
    let session: StoredCallSession | undefined = sessionId ? this.sessions.get(sessionId) : undefined;
    let openAiSocket: WebSocket | undefined;

    const cleanup = () => {
      if (sessionId) {
        this.sessions.delete(sessionId);
      }

      if (
        openAiSocket &&
        (openAiSocket.readyState === WebSocket.OPEN || openAiSocket.readyState === WebSocket.CONNECTING)
      ) {
        openAiSocket.close();
      }

      if (twilioSocket.readyState === WebSocket.OPEN || twilioSocket.readyState === WebSocket.CONNECTING) {
        twilioSocket.close();
      }
    };

    const openRealtimeSocket = (resolvedSession: StoredCallSession) => {
      if (!config.openAiApiKey) {
        twilioSocket.close(1011, "Missing OPENAI_API_KEY");
        return;
      }

      console.log("[twilio-media] opening OpenAI realtime socket", {
        sessionId: resolvedSession.id,
        model: config.openAiRealtimeModel
      });

      openAiSocket = new WebSocket(
        `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(config.openAiRealtimeModel)}`,
        {
          headers: {
            Authorization: `Bearer ${config.openAiApiKey}`,
            "OpenAI-Beta": "realtime=v1"
          }
        }
      );

      openAiSocket.on("open", () => {
        console.log("[openai-realtime] socket open", { sessionId: resolvedSession.id });
        openAiSocket?.send(
          JSON.stringify({
            type: "session.update",
            session: {
              model: config.openAiRealtimeModel,
              modalities: ["audio", "text"],
              input_audio_format: "g711_ulaw",
              output_audio_format: "g711_ulaw",
              turn_detection: {
                type: "server_vad"
              },
              voice: (resolvedSession.voice && VALID_VOICES.has(resolvedSession.voice))
                ? resolvedSession.voice
                : config.openAiVoice,
              instructions: buildCallInstructions(resolvedSession)
            }
          })
        );
      });

      openAiSocket.on("message", (raw) => {
        let event: RealtimeEvent;
        try {
          event = JSON.parse(raw.toString()) as RealtimeEvent;
        } catch {
          console.error("[openai-realtime] malformed JSON message", { sessionId: resolvedSession.id });
          return;
        }

        if (
          event.type === "error" ||
          event.type === "session.created" ||
          event.type === "session.updated" ||
          event.type === "response.done"
        ) {
          console.log("[openai-realtime] event", {
            sessionId: resolvedSession.id,
            type: event.type,
            payload: raw.toString()
          });
        }

        if (event.type === "session.updated") {
          openAiSocket?.send(
            JSON.stringify({
              type: "response.create"
            })
          );
        }

        if ((event.type === "response.output_audio.delta" || event.type === "response.audio.delta") && event.delta && streamSid) {
          twilioSocket.send(
            JSON.stringify({
              event: "media",
              streamSid,
              media: {
                payload: event.delta
              }
            })
          );
        }

        if (event.type === "input_audio_buffer.speech_started" && streamSid) {
          twilioSocket.send(
            JSON.stringify({
              event: "clear",
              streamSid
            })
          );
        }
      });

      openAiSocket.on("close", (code, reason) => {
        console.log("[openai-realtime] socket closed", {
          sessionId: resolvedSession.id,
          code,
          reason: reason.toString()
        });
        cleanup();
      });
      openAiSocket.on("error", (error) => {
        console.error("[openai-realtime] socket error", {
          sessionId: resolvedSession.id,
          error: error instanceof Error ? error.message : String(error)
        });
        cleanup();
      });
    };

    twilioSocket.on("message", (raw) => {
      let event: {
        event: string;
        start?: {
          streamSid: string;
          customParameters?: Record<string, string>;
        };
        media?: { payload: string };
      };
      try {
        event = JSON.parse(raw.toString());
      } catch {
        console.error("[twilio-media] malformed JSON message", { sessionId });
        return;
      }

      switch (event.event) {
        case "start":
          streamSid = event.start?.streamSid ?? "";
          sessionId = sessionId || event.start?.customParameters?.sessionId || "";
          session = sessionId ? this.sessions.get(sessionId) : undefined;
          console.log("[twilio-media] stream started", {
            sessionId,
            streamSid,
            customParameters: event.start?.customParameters,
            hasSession: Boolean(session)
          });

          if (!session) {
            console.error("[twilio-media] unknown call session", { sessionId });
            twilioSocket.close(1008, "Unknown call session");
            return;
          }

          openRealtimeSocket(session);
          break;
        case "media":
          if (openAiSocket?.readyState === WebSocket.OPEN && event.media?.payload) {
            openAiSocket.send(
              JSON.stringify({
                type: "input_audio_buffer.append",
                audio: event.media.payload
              })
            );
          }
          break;
        case "stop":
          console.log("[twilio-media] stream stopped", {
            sessionId,
            streamSid
          });
          cleanup();
          break;
        default:
          break;
      }
    });

    twilioSocket.on("close", (code, reason) => {
      console.log("[twilio-media] socket closed", {
        sessionId,
        code,
        reason: reason.toString()
      });
      cleanup();
    });
    twilioSocket.on("error", (error) => {
      console.error("[twilio-media] socket error", {
        sessionId,
        error: error instanceof Error ? error.message : String(error)
      });
      cleanup();
    });
  }

  mediaStreamUrl(sessionId?: string): string {
    if (!config.publicBaseUrl) {
      throw new Error("Missing PUBLIC_BASE_URL");
    }

    const base = `${websocketBaseUrl(config.publicBaseUrl)}/twilio-media`;
    return sessionId ? `${base}?sessionId=${encodeURIComponent(sessionId)}` : base;
  }
}
