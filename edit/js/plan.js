// From webrender/reddit-map-posts-app, src/site/plan.ts. ADR numbers are that repo's.
import { categoryColors, regionColors } from './category-color.js';
import { groupPinsByRegion } from './region.js';
import { groupPinsByCategory, showsHeadings } from './sidebar.js';
/** The heading over the Pins that are in no Region, as the Sidebar has it. */
export const elsewhereName = 'Elsewhere';
/**
 * What to print, worked out from an Export by the same rules the Sidebar reads
 * a Map by: Regions oldest first, Categories alphabetical, Pins by title. An
 * Export carries no ids and no ages, so both are made up here from the order it
 * lists things in — which is the order an Import would have stamped them in, so
 * the colours come out the same as the Map's own.
 *
 * Numbers restart in every Section, because a Section's map shows only its own
 * Pins and a reader matches a marker to a card within one page.
 */
export function planPrint(file) {
  const listed = file.pins.map((pin, index) => ({
    ...pin,
    id: `pin-${index}`,
    createdAt: index + 1,
  }));
  const regions = (file.regions ?? []).map((region, index) => ({
    ...region,
    id: `region-${index}`,
    createdAt: index + 1,
  }));
  const pins = listed.map(({ region, ...pin }) => ({
    ...pin,
    homeRegionId: regions.find(candidate => candidate.name === region)?.id,
  }));
  // An Export from a Map that was reordered lists its Pins in that order, so the
  // ids handed out above, which follow the list, are the order. Any other file's
  // list order means nothing and the Pins sort by title, as they always did.
  const order = file.ordered ? pins.map(pin => pin.id) : [];
  const sections = groupPinsByRegion(pins, regions).map(group => {
    const groups = [];
    const numbered = [];
    const categoryGroups = groupPinsByCategory(group.pins, order);
    for (const categoryGroup of categoryGroups) {
      const groupPins = categoryGroup.pins.map(pin => {
        const entry = { number: numbered.length + 1, pin };
        numbered.push(entry);
        return entry;
      });
      groups.push({ category: categoryGroup.category, pins: groupPins });
    }
    const name = group.region
      ? group.region.name
      : regions.length
        ? elsewhereName
        : undefined;
    return {
      region: group.region,
      name,
      groups,
      pins: numbered,
      headings: showsHeadings(categoryGroups),
    };
  });
  return {
    pins,
    regions,
    sections,
    categoryColors: categoryColors(pins),
    regionColors: regionColors(regions),
  };
}
/**
 * Whether the overview map earns a page. It exists to show how the Regions sit
 * against each other, so with one Region or none the Section's own map already
 * is the whole Map and a second, less detailed one would only repeat it.
 */
export function showsOverview(plan) {
  return plan.regions.length > 1;
}
