export type SearchInput = {
  query: string;
  near: string;
  constraint?: string;
  limit?: number;
};

export type SearchOptions = {
  onTrace?: (message: string) => void;
};

export type PlaceCandidate = {
  name: string;
  href: string;
  snippet?: string;
};

export type PlaceResult = PlaceCandidate & {
  address?: string;
  phoneNumber?: string;
  website?: string;
  rating?: number;
  reviewCount?: number;
  openStatus?: string;
  category?: string;
  matched: boolean;
  matchScore: number;
  matchReasons: string[];
  rawText?: string;
};

export type CallGoal = "reservation" | "availability" | "custom";

export type CallRequest = {
  placeName: string;
  placePhoneNumber: string;
  goal: CallGoal;
  userConstraint: string;
  notes?: string;
  voice?: string;
  tonePersonality?: string;
};

export type StoredCallSession = CallRequest & {
  id: string;
  createdAt: string;
};
