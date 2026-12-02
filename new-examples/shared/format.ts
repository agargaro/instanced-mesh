/** Short count for the panel: 950, 177k, 13.1M. */
export function formatCount(value: number): string {
  if (value < 1000) return String(Math.round(value));
  if (value < 999_500) return `${Math.round(value / 1000)}k`;
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

/** Integer with thousands separators: 50,000. */
export function formatInteger(value: number): string {
  return value.toLocaleString('en-US');
}

/** Part of a total, with its percentage: 1,250 of 50,000 (2.5%). */
export function formatShare(part: number, total: number): string {
  const percent = total > 0 ? (part / total) * 100 : 0;
  return `${formatInteger(part)} of ${formatInteger(total)} (${percent.toFixed(1)}%)`;
}
