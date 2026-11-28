export function formatTokenAmount(value: bigint, decimals = 6): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const unit = 10n ** BigInt(decimals);
  const whole = (absolute / unit).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (absolute % unit).toString().padStart(decimals, "0").replace(/0+$/, "");
  const amount = fraction ? `${whole}.${fraction}` : whole;
  return negative ? `-${amount}` : amount;
}

export function formatNativeAmount(value: bigint): string {
  const whole = value / 10n ** 18n;
  const fraction = (value % 10n ** 18n).toString().padStart(18, "0").slice(0, 5).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function shortAddress(address: string): string {
  if (address.length < 12) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function formatCountdown(deadline: bigint, now: bigint): string {
  if (deadline <= now) return "Deadline passed";
  const seconds = Number(deadline - now);
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainingSeconds = seconds % 60;
  if (days > 0) return `${days}d ${hours}h remaining`;
  if (hours > 0) return `${hours}h ${minutes}m remaining`;
  if (minutes > 0) return `${minutes}m ${remainingSeconds}s remaining`;
  return `${remainingSeconds}s remaining`;
}

export function coverageDescription(collateral: bigint, contribution: bigint): string {
  if (contribution <= 0n) return "Coverage unavailable";
  const whole = collateral / contribution;
  const remainder = collateral % contribution;
  if (remainder === 0n) return `${whole}× contribution`;
  const scaled = (remainder * 100n) / contribution;
  return `${whole}.${scaled.toString().padStart(2, "0")}× contribution`;
}

export const COMMITTEE_STATUS: Record<number, string> = {
  0: "Funding",
  1: "Active",
  2: "Paused for resolution",
  3: "Completed",
  4: "Dissolved",
  5: "Cancelled",
};

export const ROUND_STATUS: Record<number, string> = {
  0: "Pending",
  1: "Active",
  2: "Default resolution",
  3: "Settled",
  4: "Skipped — member expelled",
  5: "Dissolved",
};
