import type { PlaceResult } from "./types.js";

type ConstraintMatch = {
  matched: boolean;
  score: number;
  reasons: string[];
};

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "any",
  "for",
  "has",
  "have",
  "in",
  "is",
  "it",
  "me",
  "near",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "with"
]);

const PHRASE_RULES: Array<{ phrase: string; score: number }> = [
  { phrase: "open now", score: 4 },
  { phrase: "takes reservations", score: 4 },
  { phrase: "accepts reservations", score: 4 },
  { phrase: "walk in", score: 2 },
  { phrase: "walk-in", score: 2 },
  { phrase: "delivery", score: 2 },
  { phrase: "pickup", score: 2 },
  { phrase: "takeout", score: 2 },
  { phrase: "24 hours", score: 3 }
];

function normalize(value: string | undefined): string {
  return (value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9+]+/i)
    .map((token) => token.trim())
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
}

export function scoreConstraint(place: Pick<PlaceResult, "name" | "snippet" | "address" | "openStatus" | "category" | "website" | "rawText">, constraint?: string): ConstraintMatch {
  const cleanConstraint = normalize(constraint);
  if (!cleanConstraint) {
    return {
      matched: true,
      score: 0,
      reasons: []
    };
  }

  const haystack = normalize(
    [
      place.name,
      place.snippet,
      place.address,
      place.openStatus,
      place.category,
      place.website,
      place.rawText
    ]
      .filter(Boolean)
      .join("\n")
  );

  const reasons: string[] = [];
  let score = 0;

  for (const rule of PHRASE_RULES) {
    if (cleanConstraint.includes(rule.phrase) && haystack.includes(rule.phrase)) {
      score += rule.score;
      reasons.push(`Matched phrase "${rule.phrase}"`);
    }
  }

  for (const token of tokenize(cleanConstraint)) {
    if (haystack.includes(token)) {
      score += 1;
      reasons.push(`Matched token "${token}"`);
    }
  }

  if (cleanConstraint.includes("open now")) {
    const openText = normalize(place.openStatus);
    if (openText.includes("open")) {
      score += 2;
      reasons.push(`Status suggests open: "${place.openStatus}"`);
    } else {
      score -= 2;
    }
  }

  return {
    matched: score > 0,
    score,
    reasons: Array.from(new Set(reasons)).slice(0, 6)
  };
}
