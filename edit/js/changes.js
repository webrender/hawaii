// Works out what someone changed: the map as it was published against the map
// as they left it, as the list of changes _tools/apply_changes.rb reads. It is
// a comparison rather than a log, so moving a pin away and back is no change.

import { groupPinsByRegion } from './region.js';
import { sortPins } from './pin-order.js';

const newTab = '{:target="_blank"}';

/** Description text as the guides store it, with links opening in a new tab. */
function toStored(text) {
  return text.replace(/(\]\([^)\s]+\))(?!\{:)/g, `$1${newTab}`);
}

/** The reverse, which is what people read and edit. */
export function fromStored(text) {
  return text.replaceAll(newTab, '').trim();
}

/**
 * @returns {{changes: object[], images: Map<string, string>}} `images` maps a
 *   placeholder used as a pin's `image` to the data: URL it stands for.
 */
export function findChanges(base, now) {
  const changes = [];
  const images = new Map();
  const baseRegions = new Map(base.regions.map(region => [region.id, region]));
  const basePins = new Map(base.pins.map(pin => [pin.id, pin]));
  const nowRegions = new Set(now.regions.map(region => region.id));
  const nowPins = new Set(now.pins.map(pin => pin.id));

  // Regions first, so that pins can be put in them by their new names.
  for (const region of now.regions) {
    const before = baseRegions.get(region.id);
    if (!before) {
      changes.push({
        op: 'region-add',
        name: region.name,
        color: region.color,
        polygon: region.polygon.map(toPair),
      });
      continue;
    }
    const set = {};
    if (region.name !== before.name) set.name = region.name;
    if (!same(region.polygon, before.polygon)) set.polygon = region.polygon.map(toPair);
    if (Object.keys(set).length) changes.push({ op: 'region-update', name: before.name, set });
  }

  const regionOf = new Map();
  const groups = groupPinsByRegion(now.pins, now.regions).filter(group => group.region);
  for (const group of groups) {
    for (const pin of group.pins) regionOf.set(pin.id, group.region);
  }

  for (const pin of base.pins) {
    if (nowPins.has(pin.id)) continue;
    changes.push({
      op: 'pin-delete',
      pin: reference(pin),
      was: { description: pin.storedDescription ?? null },
    });
  }

  const added = [];
  for (const pin of now.pins) {
    const before = basePins.get(pin.id);
    if (!before) {
      added.push(pin);
      continue;
    }
    const { set, was } = pinChanges(before, pin, images);
    if (regionOf.get(pin.id)?.id !== before.homeRegionId) set.region = regionOf.get(pin.id)?.name;
    if (Object.keys(set).length) changes.push({ op: 'pin-update', pin: reference(before), was, set });
  }
  for (const pin of added) {
    const { set } = pinChanges({ links: [] }, pin, images);
    for (const key of Object.keys(set)) if (set[key] === null) delete set[key];
    changes.push({ op: 'pin-add', key: pin.id, region: regionOf.get(pin.id)?.name, set });
  }

  for (const group of groups) {
    const here = new Set(group.pins.map(pin => pin.id));
    // Where the changes above leave the list, before anything is reordered:
    // pins that stayed, then pins that moved in, then new ones.
    const natural = [
      ...base.pins.filter(pin => here.has(pin.id) && pin.homeRegionId === group.region.id),
      ...now.pins.filter(
        pin => here.has(pin.id) && basePins.has(pin.id) && basePins.get(pin.id).homeRegionId !== group.region.id,
      ),
      ...added.filter(pin => here.has(pin.id)),
    ].map(pin => pin.id);
    const wanted = sortPins(group.pins, now.order).map(pin => pin.id);
    if (same(natural, wanted)) continue;
    changes.push({
      op: 'order',
      region: group.region.name,
      pins: wanted.map(id => (basePins.has(id) ? reference(basePins.get(id)) : { key: id })),
    });
  }

  for (const region of base.regions) {
    if (!nowRegions.has(region.id)) changes.push({ op: 'region-delete', name: region.name });
  }
  if ((now.summary ?? '') !== (base.summary ?? '')) {
    changes.push({ op: 'summary', was: base.storedSummary ?? '', text: toStored(now.summary ?? '') });
  }
  return { changes, images };
}

/** What a pin was called and where it was, which is all the map file can be searched by. */
function reference(pin) {
  return { title: pin.title, coords: toPair(pin.location) };
}

function toPair({ lat, lng }) {
  return [lat, lng];
}

function pinChanges(before, pin, images) {
  const set = {};
  const was = {};
  if (pin.title !== before.title) set.title = pin.title;
  if (!same(pin.location, before.location)) set.coords = toPair(pin.location);
  if ((pin.category ?? '') !== (before.category ?? '')) set.category = pin.category || null;
  if ((pin.description ?? '') !== (before.description ?? '')) {
    set.description = pin.description ? toStored(pin.description) : null;
    was.description = before.storedDescription ?? null;
  }
  if ((pin.link ?? '') !== (before.link ?? '')) {
    // The form edits the first link; any others a pin has are left alone.
    set.links = [...(pin.link ? [pin.link] : []), ...before.links.slice(1)];
  }
  if ((pin.imageUrl ?? '') !== (before.imageUrl ?? '')) {
    if (pin.imageUrl?.startsWith('data:')) {
      const key = `image-${images.size + 1}`;
      images.set(key, pin.imageUrl);
      set.image = key;
    } else set.image = pin.imageUrl ? pin.imageUrl.split('/').pop() : null;
  }
  return { set, was };
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
