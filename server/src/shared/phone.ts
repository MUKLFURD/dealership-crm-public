/** US phone helpers. Numbers are stored as 10 digits and shown as (123) 456-7890. */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let digits = input.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  return digits.length === 10 ? digits : null;
}

export function formatPhone(digits: string | null | undefined): string {
  if (!digits || digits.length !== 10) return digits ?? '';
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

/** E.164 form, only for talking to Twilio. */
export function toE164(digits: string): string {
  return `+1${digits}`;
}

export function normalizeEmail(input: string | null | undefined): string | null {
  const v = input?.trim().toLowerCase();
  return v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}
