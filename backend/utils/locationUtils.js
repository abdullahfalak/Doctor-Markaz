/**
 * Peshawar-only location scope helpers.
 *
 * Doctor Markaz operates exclusively in Peshawar, Pakistan. Legacy district seeds
 * from earlier KPK prototypes are excluded from public discovery without mutating
 * or deleting historical database rows.
 */

const LEGACY_NON_PESHAWAR_AREAS = Object.freeze([
  "charsadda",
  "nowshera",
  "mardan",
  "shabqadar",
  "tangi",
  "utmanzai",
  "rajjar",
  "prang",
  "tarnab",
]);

const RECOMMENDED_PESHAWAR_LOCALITIES = Object.freeze([
  "Hayatabad",
  "University Town",
  "Saddar",
  "Peshawar Cantt",
  "Dabgari Gardens",
  "Board Bazaar",
  "Peshawar City",
]);

function isLegacyNonPeshawarArea(name) {
  if (typeof name !== "string") return false;
  return LEGACY_NON_PESHAWAR_AREAS.includes(name.trim().toLowerCase());
}

module.exports = {
  LEGACY_NON_PESHAWAR_AREAS,
  RECOMMENDED_PESHAWAR_LOCALITIES,
  isLegacyNonPeshawarArea,
};
