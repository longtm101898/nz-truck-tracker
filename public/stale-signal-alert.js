export function staleSignalTransition(previous, staleTrucks, notify) {
  const current = new Set(staleTrucks.map(({ id }) => id));
  return {
    current,
    incoming: notify && previous ? staleTrucks.filter(({ id }) => !previous.has(id)) : [],
    recovered: previous ? [...previous].some(id => !current.has(id)) : false,
  };
}
