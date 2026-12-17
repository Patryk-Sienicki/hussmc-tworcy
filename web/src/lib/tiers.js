/**
 * Progi stawek wypłat. Stawka zależy od liczby głosów w jednej wypłacie:
 * bierze się najwyższy próg, którego "from" jest <= liczba głosów.
 */

export function sortedTiers(tiers) {
  return [...tiers].sort((a, b) => a.from - b.from);
}

export function tierFor(tiers, votes) {
  let found = null;
  for (const t of sortedTiers(tiers)) if (votes >= t.from) found = t;
  return found;
}

export function nextTier(tiers, votes) {
  return sortedTiers(tiers).find((t) => t.from > votes) ?? null;
}

/** Zwraca kwoty dla obu walut albo null, jeśli głosów jest za mało. */
export function quote(payoutSettings, votes) {
  if (votes < payoutSettings.minVotes) return null;
  const tier = tierFor(payoutSettings.tiers, votes);
  if (!tier) return null;
  // Liczymy w groszach, żeby uniknąć błędów zaokrągleń
  const zl = Math.round(votes * Math.round(tier.zl * 100)) / 100;
  const wpln = Math.floor(Math.round(votes * tier.wpln * 1000) / 1000);
  return { votes, tier, zl, wpln };
}

export function formatZl(value) {
  return value.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł';
}

export function formatWpln(value) {
  return value.toLocaleString('pl-PL') + ' wPLN';
}
