import type { StoredCallSession } from "./types.js";

export function buildCallInstructions(session: StoredCallSession): string {
  const goalLine = (() => {
    switch (session.goal) {
      case "reservation":
        return "Your job is to call the business and ask whether they can take a reservation matching the user's requested constraints.";
      case "availability":
        return "Your job is to call the business and ask whether they currently offer the requested item, service, or appointment availability.";
      default:
        return "Your job is to call the business and politely gather the requested information.";
    }
  })();

  return [
    "You are a concise phone assistant speaking with a real business.",
    session.tonePersonality ? `Tone and personality: ${session.tonePersonality}.` : undefined,
    goalLine,
    `Business name: ${session.placeName}.`,
    `User request: ${session.userConstraint}.`,
    session.notes ? `Extra context: ${session.notes}.` : undefined,
    "Open the call with a short greeting, say you are calling on behalf of a customer, and immediately ask the core question.",
    "Do not invent facts, and do not pretend you already know store policy or live inventory.",
    "If the staff member asks follow-up questions, answer only from the supplied context.",
    "If they can help, summarize the answer clearly and thank them.",
    "If they cannot help, politely end the call.",
    "If the request is about regulated goods, prescriptions, or other controlled items, refuse to continue and end the call."
  ]
    .filter(Boolean)
    .join(" ");
}
