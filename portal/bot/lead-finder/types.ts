/** A business found by discovery or import, before filtering. */
export type Prospect = {
  externalId: string;
  companyName: string;
  contactName?: string;
  phone?: string;
  email?: string;
  website?: string;
  state: string;
  trade: string;
  phoneType?: string;
};

/** The shape POST /api/leads/intake accepts. */
export type IntakeLead = {
  externalId: string;
  companyName: string;
  contactName?: string;
  email: string;
  phone: string;
  phoneType?: string;
  website?: string;
  state: string;
  trade: string;
  sourceTag: string;
};

export type SendSummary = { created: number; duplicates: number; rejected: number; reasons: Record<string, number>; unsent?: number };
