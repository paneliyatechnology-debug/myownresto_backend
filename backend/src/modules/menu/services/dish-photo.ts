function words(name: string) {
  return name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

export function dishSearchName(name: string) {
  const key = words(name);
  return /^(pani ?puri|pani ?poori|gol ?gappa|gol ?gappe|પાણી ?પુરી|पानी ?पुरी)$/.test(key)
    ? 'pani puri' : key;
}

export function matchesDishTitle(dish: string, title: string) {
  const name = dishSearchName(dish);
  const file = words(title.replace(/^file:/i, '').replace(/\.[^.]+$/, ''));
  return name.length >= 2 && (' ' + file + ' ').includes(' ' + name + ' ')
    && !/\b(logo|map|flag|icon|poster|sign|menu|shop|stall|vendor|restaurant|packaging|chess|advertisement)\b/.test(file);
}
