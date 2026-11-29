// Case Lab — blends the player's own suspects and rooms into a case's
// pools. Pure data in, data out: no DOM, no storage (progress.js persists
// the names). The Mystery Engine never knows an entry was custom; it just
// receives a normal pools object.
//
// Public API:
//   buildCasePools(basePools, custom, rng?) -> pools

const MAX_PER_CATEGORY = 8;

// Custom suspects have no real bio, so they share a generic one.
const CUSTOM_SUSPECT_ROLE = "Mystery Guest";
const CUSTOM_SUSPECT_COLOR = "#6b5a48";
const CUSTOM_SUSPECT_QUIRKS = [
  "Nobody's quite sure how they got into the kitchen.",
  "Claims to be \"just visiting\" — for the third night in a row.",
  "Keeps asking what's for dessert.",
  "Was spotted near the pantry more than once.",
];

function defaultRng() {
  return Math.random();
}

function shuffle(list, rng) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function customEntries(names, real, prefix, extra) {
  const taken = new Set(real.map((entry) => entry.name.toLowerCase()));
  return names
    .map((name) => String(name).trim())
    .filter((name) => name && !taken.has(name.toLowerCase()))
    .slice(0, MAX_PER_CATEGORY)
    .map((name, i) => ({ id: `${prefix}-${i}`, name, custom: true, ...extra(i) }));
}

/** Custom entries take their slots first; real entries (a random subset,
 * kept in their original order) fill the rest, up to MAX_PER_CATEGORY. */
function blend(real, custom, rng) {
  if (custom.length === 0) return real;
  const room = Math.max(0, MAX_PER_CATEGORY - custom.length);
  const keep = new Set(shuffle(real, rng).slice(0, room));
  return [...real.filter((entry) => keep.has(entry)), ...custom];
}

/**
 * @param {{suspects: object[], rooms: object[], objects: object[]}} basePools
 * @param {{who?: string[], where?: string[]}} custom
 */
function buildCasePools(basePools, custom = {}, rng = defaultRng) {
  const who = customEntries(custom.who || [], basePools.suspects, "custom-who", (i) => ({
    role: CUSTOM_SUSPECT_ROLE,
    quirk: CUSTOM_SUSPECT_QUIRKS[i % CUSTOM_SUSPECT_QUIRKS.length],
    color: CUSTOM_SUSPECT_COLOR,
  }));
  const where = customEntries(custom.where || [], basePools.rooms, "custom-where", () => ({}));

  return {
    ...basePools,
    suspects: blend(basePools.suspects, who, rng),
    rooms: blend(basePools.rooms, where, rng),
  };
}

export { buildCasePools, MAX_PER_CATEGORY };
