/**
 * Grouping for the source picker (IRISC-40).
 *
 * The picker lists "All" first, then every configured instance grouped by its
 * static provider type (email, telegram, ...), in the order Iris returned them.
 * Kept React-free so the grouping rules are unit-testable.
 */
import type { IrisProvider } from "../types/provider";

export interface ProviderGroup {
  type: string;
  label: string;
  providers: IrisProvider[];
}

const KNOWN_LABELS: Record<string, string> = {
  email: "Email",
  telegram: "Telegram",
  imap: "Email",
  smtp: "Email",
  sms: "SMS",
  whatsapp: "WhatsApp",
};

export function providerTypeLabel(type: string): string {
  const known = KNOWN_LABELS[type.toLowerCase()];
  if (known) return known;
  if (type.length === 0) return "Other";
  return type.charAt(0).toUpperCase() + type.slice(1);
}

/** Display name for one instance; falls back to the id when Iris sent none. */
export function providerDisplayName(provider: IrisProvider): string {
  return provider.name.length > 0 ? provider.name : provider.id;
}

export function groupProviders(providers: IrisProvider[]): ProviderGroup[] {
  const order: string[] = [];
  const byType = new Map<string, IrisProvider[]>();
  for (const provider of providers) {
    const type = provider.providerType.length > 0 ? provider.providerType : "other";
    if (!byType.has(type)) {
      byType.set(type, []);
      order.push(type);
    }
    byType.get(type)!.push(provider);
  }
  return order.map((type) => ({
    type,
    label: providerTypeLabel(type),
    providers: byType.get(type)!,
  }));
}
