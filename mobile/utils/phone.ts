/** Mise en forme pendant la frappe : 0470 11 22 33. Les numéros internationaux
 *  (+33…, 0032…, 32…) sont laissés tels quels : leur découpage varie selon le pays. */
export function formatPhoneInput(text: string): string {
  const digits = text.replace(/\D/g, '');
  if (text.trim().startsWith('+')) return `+${digits.slice(0, 16)}`;
  if (!digits.startsWith('0') || digits.startsWith('00')) return digits.slice(0, 18);
  const d = digits.slice(0, 10);
  return [d.slice(0, 4), d.slice(4, 6), d.slice(6, 8), d.slice(8)].filter(Boolean).join(' ');
}
