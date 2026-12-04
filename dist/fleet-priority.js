export const ALL = 'all';
export const NEEDS_ATTENTION = 'needs-attention';
export const ARRIVING_SOON = 'arriving-soon';
export const ON_THE_WAY = 'on-the-way';
export const ARRIVED = 'arrived';

const categories = [NEEDS_ATTENTION, ARRIVING_SOON, ON_THE_WAY, ARRIVED];

export function fleetCategory({ stale, arrived, remainS }) {
  if (stale) return NEEDS_ATTENTION;
  if (arrived) return ARRIVED;
  if (Number.isFinite(remainS) && remainS >= 0 && remainS <= 30 * 60) return ARRIVING_SOON;
  return ON_THE_WAY;
}

export function fleetFilter(hash) {
  const filter = new URLSearchParams(hash.slice(1)).get('fleet');
  return categories.includes(filter) ? filter : ALL;
}

export function compareFleetEntries(filter, a, b) {
  const priority = filter === NEEDS_ATTENTION ? a.s.anchorAt - b.s.anchorAt
    : filter === ARRIVING_SOON ? a.st.remainS - b.st.remainS
    : 0;
  return priority || a.s.plate.localeCompare(b.s.plate, 'en-NZ');
}
