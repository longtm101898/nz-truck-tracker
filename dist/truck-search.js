const normalise = text => text.toLocaleLowerCase('en-NZ').normalize('NFKD').replace(/\p{M}/gu, '');

export function truckSearchTerms(query) {
  return normalise(query).match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function matchesTruckSearch(plate, route, terms) {
  const text = normalise(`${plate} ${route}`);
  return terms.every(term => text.includes(term));
}
