// The map being edited. In the Reddit app every edit is a call to a server;
// here the same calls change a draft kept in this browser, and nothing leaves
// it until the person sends the lot. Each function answers as the app's did:
// what was stored, or nothing where it was refused — see `refusal()` for why.

import { categoryPalette, regionColors } from './category-color.js';
import { findChanges, fromStored } from './changes.js';
import { regionAtLocation, regionForPin } from './region.js';
import {
  CATEGORY_MAX,
  DESCRIPTION_MAX,
  labelProblem,
  linkProblem,
  locationProblem,
  markdownProblem,
  REGION_NAME_MAX,
  SUMMARY_MAX,
  TITLE_MAX,
} from './rules.js';

const imageFolder = '/assets/img/';

/**
 * The guides mark what a place is with emoji in its title. Where a pin has no
 * category of its own, the first of these is read as one, so that the guides
 * filter and colour by category without every pin having to be edited. It is
 * never written back. 🐶 is left out: it says who may come, not what it is.
 */
const emojiCategories = {
  '🍔': 'Food',
  '🛍': 'Shopping',
  '🏖': 'Beach',
  '✈': 'Airport',
  '🌋': 'Volcano',
  '🍷': 'Winery',
};

/** The map as published, and as it is now. */
let base;
let now;
let storageKey;
let lastRefusal = '';
let listener = () => {};
let saved = true;

/** Why the last call was refused, in words for the person who made it. */
export function refusal(otherwise) {
  return lastRefusal || otherwise;
}

/** Called whenever the number of changes may have. */
export function onDraftChange(callback) {
  listener = callback;
}

export function draftChanges() {
  return findChanges(base, now);
}

/** Whether the draft would survive closing the page. */
export function isDraftSaved() {
  return saved;
}

export function discardDraft() {
  localStorage.removeItem(storageKey);
}

/** @returns {{title: string, introHtml: string, restored: boolean} | undefined} */
export async function openDraft(slug, url) {
  const rsp = await fetch(url).catch(() => undefined);
  if (!rsp?.ok) return;
  const published = (await rsp.json())[slug];
  if (!published) return;

  storageKey = `map-draft:${slug}`;
  base = readPublished(published);
  now = structuredClone(base);
  const restored = restore();
  return { title: published.title, introHtml: published.intro, restored };
}

function restore() {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    if (!stored?.base?.pins || !stored?.now?.pins) return false;
    // The draft keeps the map it was started from, even if a newer one has been
    // published: its changes are only right against that one, and the ones that
    // no longer fit are caught when the submission is applied.
    ({ base, now } = stored);
    return true;
  } catch {
    return false;
  }
}

function changed() {
  lastRefusal = '';
  try {
    if (findChanges(base, now).changes.length) {
      localStorage.setItem(storageKey, JSON.stringify({ base, now }));
    } else localStorage.removeItem(storageKey);
    saved = true;
  } catch {
    // Storage is full, which takes a good few photos, or turned off.
    saved = false;
  }
  listener();
}

function refuse(reason) {
  lastRefusal = reason;
  return undefined;
}

// --- Reading the published map -----------------------------------------------

function readPublished(published) {
  const regions = [];
  const pins = [];
  for (const [index, [name, region]] of Object.entries(published.maps).entries()) {
    const id = `region-${index}`;
    const ring = region.polygonCoords.map(({ lat, lng }) => ({ lat, lng }));
    const [first, last] = [ring[0], ring.at(-1)];
    // The file repeats the first corner at the end; the editor does not.
    if (ring.length > 3 && first.lat === last.lat && first.lng === last.lng) ring.pop();
    regions.push({ id, createdAt: index + 1, name, polygon: ring, color: toHex(region) });

    for (const [place, marker] of (region.markers ?? []).entries()) {
      const pin = {
        id: `pin-${index}-${place}`,
        createdAt: pins.length + 1,
        homeRegionId: id,
        title: marker.title,
        location: { lat: marker.coords[0], lng: marker.coords[1] },
        links: marker.links ?? [],
      };
      const category = marker.category ?? categoryFromTitle(marker.title);
      if (category) pin.category = category;
      if (marker.description) {
        pin.storedDescription = marker.description;
        pin.description = fromStored(marker.description);
      }
      if (pin.links[0]) pin.link = pin.links[0];
      if (marker.image) pin.imageUrl = imageFolder + marker.image;
      pins.push(pin);
    }
  }
  const out = { pins, regions, order: pins.map(pin => pin.id) };
  if (published.summary) {
    out.storedSummary = published.summary;
    out.summary = fromStored(published.summary);
  }
  return out;
}

function categoryFromTitle(title) {
  for (const char of title) {
    if (emojiCategories[char]) return emojiCategories[char];
  }
}

function toHex({ markerColor, polygonColor }) {
  if (/^[0-9a-f]{6}$/i.test(markerColor)) return `#${markerColor}`;
  const parts = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(polygonColor ?? '');
  if (!parts) return categoryPalette[0];
  return `#${parts.slice(1).map(part => Number(part).toString(16).padStart(2, '0')).join('')}`;
}

// --- The app's calls ---------------------------------------------------------

export async function fetchGetMap() {
  return structuredClone({ pins: now.pins, regions: now.regions, order: now.order, summary: now.summary });
}

function round({ lat, lng }) {
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function pinProblem(req) {
  if (req.title !== undefined && !req.title) return 'A pin needs a title.';
  return (
    (req.location && locationProblem(req.location)) ||
    (req.title && labelProblem(req.title, 'A title', TITLE_MAX)) ||
    (req.category && labelProblem(req.category, 'A category', CATEGORY_MAX)) ||
    (req.description && markdownProblem(req.description, 'A description', DESCRIPTION_MAX)) ||
    (req.link && linkProblem(req.link))
  );
}

function assignPin(pin, req) {
  if (req.title !== undefined) pin.title = req.title;
  // Colours go to the oldest category first, and age is all `createdAt` is for:
  // a category given to an old pin is still a new one, and takes what is left.
  if (req.category && req.category !== pin.category) pin.createdAt = Date.now();
  for (const key of ['category', 'description', 'link']) {
    if (req[key] === undefined) continue;
    if (req[key]) pin[key] = req[key];
    else delete pin[key];
  }
  if (req.imageDataUrl) pin.imageUrl = req.imageDataUrl;
  else if (req.removeImage) delete pin.imageUrl;
}

export async function fetchAddPin(req) {
  const problem = pinProblem(req);
  if (problem) return refuse(problem);
  const pin = { id: newId('pin'), createdAt: Date.now(), location: round(req.location), links: [] };
  assignPin(pin, req);
  now.pins.push(pin);
  now.order.push(pin.id);
  changed();
  return { pin: structuredClone(pin) };
}

export async function fetchUpdatePin(req) {
  const pin = now.pins.find(candidate => candidate.id === req.id);
  if (!pin) return refuse('That pin is no longer here.');
  const problem = pinProblem(req);
  if (problem) return refuse(problem);
  if (req.location) {
    const before = regionForPin(pin, now.regions);
    pin.location = round(req.location);
    // A pin stays in the section it was filed under until it is moved, and from
    // then on it is wherever it was put.
    delete pin.homeRegionId;
    if (regionForPin(pin, now.regions)?.id !== before?.id) sendToEnd(pin.id);
  }
  assignPin(pin, req);
  changed();
  return { pin: structuredClone(pin) };
}

export async function fetchDeletePin({ id }) {
  now.pins = now.pins.filter(pin => pin.id !== id);
  now.order = now.order.filter(other => other !== id);
  changed();
  return { ok: true };
}

export async function fetchSetOrder({ order }) {
  now.order = order;
  changed();
  return { order: [...order] };
}

export async function fetchSetSummary({ summary }) {
  const text = summary.trim();
  const problem = markdownProblem(text, 'The summary', SUMMARY_MAX);
  if (problem) return refuse(problem);
  if (text) now.summary = text;
  else delete now.summary;
  changed();
  return { summary: now.summary };
}

function regionProblem({ name, polygon }, id) {
  const nameProblem = name !== undefined && labelProblem(name, 'A region name', REGION_NAME_MAX);
  if (nameProblem) return nameProblem;
  if (name === 'overview' || now.regions.some(region => region.name === name && region.id !== id)) {
    return `There is already a region called ${name}.`;
  }
  for (const vertex of polygon ?? []) {
    const problem = locationProblem(vertex);
    if (problem) return problem;
  }
}

export async function fetchAddRegion({ name, polygon }) {
  const problem = regionProblem({ name, polygon });
  if (problem) return refuse(problem);
  const region = newRegion(name, polygon);
  setRegions([...now.regions, region]);
  changed();
  return { region: structuredClone(region) };
}

export async function fetchUpdateRegion({ id, name, polygon }) {
  const region = now.regions.find(candidate => candidate.id === id);
  if (!region) return refuse('That region is no longer here.');
  const problem = regionProblem({ name, polygon }, id);
  if (problem) return refuse(problem);
  const next = { ...region };
  if (name) next.name = name;
  if (polygon) next.polygon = polygon.map(round);
  setRegions(now.regions.map(other => (other.id === id ? next : other)));
  changed();
  return { region: structuredClone(next) };
}

export async function fetchDeleteRegion({ id }) {
  if (now.regions.length === 1) return refuse('A map needs at least one region.');
  setRegions(now.regions.filter(region => region.id !== id));
  changed();
  return { ok: true };
}

/** Pins add; a summary and regions replace, as in the app. */
export async function fetchImportMap(req) {
  if (req.regions && !req.regions.length) return refuse('A map needs at least one region.');
  const names = new Set(req.regions?.map(region => region.name));
  if (req.regions && names.size !== req.regions.length) return refuse('Two regions in that export share a name.');
  for (const pin of req.pins) {
    const problem = pinProblem(pin);
    if (problem) return refuse(`“${pin.title}”: ${problem}`);
  }
  for (const { name, polygon } of req.regions ?? []) {
    const problem = labelProblem(name, 'A region name', REGION_NAME_MAX) || polygon.map(locationProblem).find(Boolean);
    if (problem) return refuse(`“${name}”: ${problem}`);
  }
  const summary = req.summary?.trim();
  const summaryProblem = summary && markdownProblem(summary, 'The summary', SUMMARY_MAX);
  if (summaryProblem) return refuse(summaryProblem);

  const replaced = {
    summary: req.summary !== undefined && !!now.summary,
    regions: req.regions ? now.regions.length : 0,
  };
  if (req.regions) {
    // A region already here under that name is that region, moved or not, so an
    // export brought back with one corner nudged is one small change.
    const byName = new Map(now.regions.map(region => [region.name, region]));
    setRegions(req.regions.reduce((regions, { name, polygon }) => {
      const known = byName.get(name);
      const next = known ? { ...known, polygon: polygon.map(round) } : newRegion(name, polygon, regions);
      if (known && samePlaces(known.polygon, next.polygon)) next.polygon = known.polygon;
      return [...regions, next];
    }, []));
  }
  if (summary) now.summary = summary;
  else if (summary === '') delete now.summary;

  const pins = req.pins.map(({ location, title, category, description, link, imageUrl, region }) => {
    const pin = { id: newId('pin'), createdAt: Date.now(), location: round(location), links: [] };
    assignPin(pin, { title, category, description, link });
    if (imageUrl) pin.imageUrl = imageUrl;
    const home = now.regions.find(candidate => candidate.name === region);
    if (home) pin.homeRegionId = home.id;
    return pin;
  });
  now.pins.push(...pins);
  now.order.push(...pins.map(pin => pin.id));
  changed();
  return structuredClone({ pins: now.pins, added: pins.length, regions: now.regions, summary: now.summary, order: now.order, replaced });
}

function samePlaces(a, b) {
  return a.length === b.length && a.every((at, i) => JSON.stringify(round(at)) === JSON.stringify(b[i]));
}

function newRegion(name, polygon, regions = now.regions) {
  const region = { id: newId('region'), createdAt: Date.now(), name, polygon: polygon.map(round) };
  region.color = regionColors([...regions, region]).get(name);
  return region;
}

/** Changes the regions, and lets go of any pin the new outlines put elsewhere. */
function setRegions(next) {
  const before = new Map(now.pins.map(pin => [pin.id, regionForPin(pin, now.regions)?.id]));
  const at = new Map(now.pins.map(pin => [pin.id, regionAtLocation(pin.location, now.regions)?.id]));
  now.regions = next;
  for (const pin of now.pins) {
    if (regionAtLocation(pin.location, next)?.id !== at.get(pin.id)) delete pin.homeRegionId;
    if (regionForPin(pin, next)?.id !== before.get(pin.id)) sendToEnd(pin.id);
  }
}

function sendToEnd(id) {
  now.order = [...now.order.filter(other => other !== id), id];
}

function newId(kind) {
  return `new-${kind}-${crypto.randomUUID().slice(0, 8)}`;
}
