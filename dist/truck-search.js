const normalise = text => text.toLocaleLowerCase('en-NZ').normalize('NFKD').replace(/\p{M}/gu, '');

export function truckSearchTerms(query) {
  return normalise(query).replace(/->|>/g, '→').match(/[\p{L}\p{N}]+|→/gu) ?? [];
}

export function matchesTruckSearch(plate, route, terms) {
  const arrow = terms.indexOf('→');
  if (arrow !== -1) {
    const [from, to] = normalise(route).split('→');
    return !!to && arrow > 0 && arrow < terms.length - 1 && terms.lastIndexOf('→') === arrow
      && terms.slice(0, arrow).every(term => from.includes(term))
      && terms.slice(arrow + 1).every(term => to.includes(term));
  }
  const text = normalise(`${plate} ${route}`);
  return terms.every(term => text.includes(term));
}
