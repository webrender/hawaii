// From webrender/reddit-map-posts-app, src/client/map.ts. ADR numbers are that repo's.
import {
  LngLatBounds,
  MapLibreMap,
  Marker,
  NavigationControl,
  setWorkerUrl,
} from 'maplibre-gl';
import { categoryColors, pinColor, regionColors, uncategorizedColor } from './category-color.js';
import {
  draftChanges,
  fetchAddPin,
  fetchAddRegion,
  fetchDeletePin,
  fetchDeleteRegion,
  fetchGetMap,
  fetchImportMap,
  fetchSetOrder,
  fetchSetSummary,
  fetchUpdatePin,
  fetchUpdateRegion,
  onDraftChange,
  openDraft,
  refusal,
} from './draft.js';
import { shrinkImage } from './image.js';
import { formatMapFile, parseMapFile, RegionMaxCount, RegionVertexMaxCount, RegionVertexMinCount } from './map-file.js';
import { parseMapLink } from './map-link.js';
import { renderMarkdown } from './markdown.js';
import { reorderGroup } from './pin-order.js';
import {
  groupPinsByRegion,
  regionAtLocation,
  regionBounds,
  regionCentroid,
  regionForPin,
  regionRing,
  sortRegionsOldestFirst,
} from './region.js';
import {
  filterPins,
  initSidebar,
  isNarrowViewport,
  isSidebarOpen,
  numberPins,
  renderSidebar,
  resolveSelection,
  scrollPinIntoView,
  scrollRegionIntoView,
  setActiveRegionSection,
  setSelectedCard,
  setSidebarOpen,
} from './sidebar.js';
import { initSubmit, showChangeCount } from './submit.js';

const mapStatus = document.getElementById('map-status');
const mapStatusText = document.getElementById('map-status-text');
const mapStatusHelp = document.getElementById('map-status-help');
const addPinBtn = document.getElementById('add-pin-btn');
const toolbarMain = document.getElementById('toolbar-main');
const toolbarFilter = document.getElementById('toolbar-filter');
const filterBtn = document.getElementById('filter-btn');
const filterCloseBtn = document.getElementById('filter-close');
const categoryFilterSelect = document.getElementById('category-filter');
const filterSwatch = document.getElementById('filter-swatch');
const categoryOptionsDatalist = document.getElementById('category-options');
const pinDialog = document.getElementById('pin-dialog');
const pinForm = document.getElementById('pin-form');
const pinDialogTitle = document.getElementById('pin-dialog-title');
const pinTitleInput = document.getElementById('pin-title');
const pinCategoryInput = document.getElementById('pin-category');
const pinDescriptionInput = document.getElementById('pin-description');
const pinLinkInput = document.getElementById('pin-link');
const pinImageInput = document.getElementById('pin-image');
const pinImagePreview = document.getElementById('pin-image-preview');
const pinRemoveImageBtn = document.getElementById('pin-remove-image');
const pinDeleteBtn = document.getElementById('pin-delete');
const pinCancelBtn = document.getElementById('pin-cancel');
const pinSaveBtn = document.getElementById('pin-save');
const pinNote = document.getElementById('pin-note');
const linkHelpDialog = document.getElementById('link-help-dialog');
const linkHelpCloseBtn = document.getElementById('link-help-close');
const pinsIoBtn = document.getElementById('pins-io-btn');
const pinsIoDialog = document.getElementById('pins-io-dialog');
const pinsIoExportText = document.getElementById('pins-io-export-text');
const pinsIoImportText = document.getElementById('pins-io-import-text');
const pinsIoCopyBtn = document.getElementById('pins-io-copy');
const pinsIoAddBtn = document.getElementById('pins-io-add');
const pinsIoCloseBtn = document.getElementById('pins-io-close');
const pinsIoNote = document.getElementById('pins-io-note');
const printBtn = document.getElementById('print-btn');
const regionsBtn = document.getElementById('regions-btn');
const toolbarRegion = document.getElementById('toolbar-region');
const regionUndoBtn = document.getElementById('region-undo-btn');
const regionDoneBtn = document.getElementById('region-done-btn');
const regionCloseBtn = document.getElementById('region-close');
const regionsDialog = document.getElementById('regions-dialog');
const regionsList = document.getElementById('regions-list');
const regionsEmpty = document.getElementById('regions-empty');
const regionsNote = document.getElementById('regions-note');
const regionsDrawBtn = document.getElementById('regions-draw');
const regionsCloseBtn = document.getElementById('regions-close');
const regionDialog = document.getElementById('region-dialog');
const regionForm = document.getElementById('region-form');
const regionDialogTitle = document.getElementById('region-dialog-title');
const regionNameInput = document.getElementById('region-name');
const regionCancelBtn = document.getElementById('region-cancel');
const regionSaveBtn = document.getElementById('region-save');
const mapSummary = document.getElementById('map-summary');
const mapSummaryBody = document.getElementById('map-summary-body');
const mapSummaryEditBtn = document.getElementById('map-summary-edit');
const summaryDialog = document.getElementById('summary-dialog');
const summaryForm = document.getElementById('summary-form');
const summaryText = document.getElementById('summary-text');
const summaryClearBtn = document.getElementById('summary-clear');
const summaryCancelBtn = document.getElementById('summary-cancel');
const summarySaveBtn = document.getElementById('summary-save');
/** Reddit's OrangeRed, the same accent the Sidebar marks a Selected Pin with. */
const selectedMarkerColor = '#d93a00';
/**
 * The drawing buffer is `pixelRatio²` fragments per CSS pixel, and a phone
 * reporting 3 makes the Map cost nine times what the same view costs at 1. That
 * is paid on every frame of a pan, so the gesture ends up chasing the finger.
 * Capping it trades a little sharpness on the densest screens for a frame rate
 * that keeps up; 2 is still retina, and screens below it are untouched.
 */
const maxPixelRatio = 2;
/**
 * Touch gestures MapLibre wires up alongside pinch-zoom and double-tap-zoom,
 * neither of which has an option of its own, and both of which a Map this small
 * fires by accident:
 *
 * - `tapDragZoom` reads a tap followed within 500ms by a one-finger drag
 *   starting within 30px of it as *zoom*. It is registered ahead of the pan and
 *   pinch handlers with no allow-list, so while it is active it blocks both:
 *   the drag zooms by a full level and pans nothing at all, or — if the finger
 *   goes sideways, since the gesture only reads vertical travel — moves nothing
 *   whatsoever. Tapping the Map is a normal thing to do here, which is what
 *   made "drag right after a tap" a gesture the reader hits constantly.
 * - `tapZoom` reads a single two-finger tap as *zoom out one level*. A gentle
 *   pinch, one where each finger travels less than that same 30px tolerance, is
 *   indistinguishable from one — so a small pinch outwards zoomed a whole level
 *   in the wrong direction.
 *
 * Both are reached by name because the options that would reach them are far
 * too blunt: `touchZoomRotate: false` would take pinch-zoom with it (and the
 * `touch-action` claim that depends on it — see ADR-0006), and
 * `doubleClickZoom: false` would take desktop double-click zoom with it.
 */
const disabledGestureHandler = ['tapDragZoom', 'tapZoom'];
/** Room left around the outermost Pins when the Map frames every one of them. */
const fitPadding = 60;
/** How long a message that reports something that already happened stays up. */
const flashStatusMs = 4000;
/** Past this many pins, labels wait until the Map is at least this close. */
const crowdedPinCount = 25;
const labelZoom = 12;
/** How close the Map gets when it goes to one Pin rather than framing them all. */
const pinZoom = 15;
/** The one GeoJSON source every Region, and the ring being traced, is drawn from. */
const regionSourceId = 'regions';
const regionFillLayerId = 'regions-fill';
const regionLineLayerId = 'regions-line';
/** How long a camera move that is only a nicety takes, unless the reader has asked for none. */
const flightMs = 600;
/** What the Map is waiting for while a new Region is being traced. */
const traceInstruction = 'Click the map to place each corner of the region.';
const reshapeInstruction = 'Drag a point to reshape the region.';
/**
 * Whether a Map Link can be pasted at all, which needs a keyboard to press ⌘V
 * on and no field to press it into. A touch device has neither, and the links
 * its Maps apps share are the short ones {@link parseMapLink} refuses anyway —
 * so it is never offered a gesture it cannot make. See ADR-0015.
 */
const canPasteMapLink = matchMedia('(hover: hover) and (pointer: fine)').matches;
/**
 * What the Map is waiting for while the Pin Drop is armed, said over the Map
 * itself since the button holding the mode is a row away from where the click
 * has to land. It is also the only place the paste is advertised, and is
 * restated after a link that could not be read, since the Map is still waiting.
 */
const dropInstruction = canPasteMapLink
  ? 'Click the map to place the pin, or paste a Google or Apple Maps link.'
  : 'Click the map to place the pin.';
let map;
let pins = [];
/** The Map's hand-made Pin order, which decides the Sidebar's order and so the numbers. */
let pinOrder = [];
/** Pin id to its number; empty in a Preview, whose markers carry none. */
let pinNumbers = new Map();
/**
 * The Map's own account of itself, absent where none has been written. Held
 * here rather than read back off the DOM so that what is shown and what would
 * be edited are the same string. See ADR-0020.
 */
let summary;
/**
 * The Map's Regions, in no particular order. Which Pins are in which is never
 * stored: {@link regionIdByPin} is worked out from these and the Pins' Locations
 * every time `render()` runs. See ADR-0021.
 */
let regions = [];
/** Every Region's name to its colour, rebuilt whenever the Regions change. */
let regionColorByName = new Map();
/** Pin id to the id of the Region it is in; absent for a Pin in none. */
let regionIdByPin = new Map();
/**
 * The Region the Sidebar's scroll has taken the camera to, or none. While one is
 * set the Map's markers are narrowed to its Pins — composed with the Category
 * filter, not replacing it.
 */
let activeRegionId;
/**
 * Whether the style has loaded, which is what a source and a layer need before
 * they can be added: `addSource` before it throws. Nothing in this app added
 * either until Regions, because every marker is a DOM `Marker`.
 */
let regionsReady = false;
const regionLabels = new Map();
let regionDraft;
let regionVertexMarkers = [];
/** The Region the name dialog is renaming, or none where it is naming the traced one. */
let namingRegionId;
const markers = new Map();
/**
 * Which colour each Category on this Map wears, rebuilt whenever the Pins
 * change and never when only the filter or the selection does — a colour
 * belongs to the Category, so narrowing the Map to one must not repaint it.
 */
let categoryColorByName = new Map();
let activeCategory = '';
let selectedPinId;
let editingPinId;
let editingLocation;
let pendingImageDataUrl;
let removeImage = false;
let pendingMarker;
let droppingPin = false;
let toolbarFace = 'main';
let statusTimeout;
const slug = new URLSearchParams(location.search).get('map') ?? '';

async function init() {
  const draft = await openDraft(slug, document.body.dataset.maps);
  if (!draft) {
    location.replace(document.body.dataset.home);
    return;
  }
  document.title = `Edit ${draft.title}`;
  document.getElementById('map-name').textContent = draft.title;
  // Written by the guide's authors and rendered when the site is built, never
  // by anyone using this page.
  document.getElementById('map-intro').innerHTML = draft.introHtml;

  // MapLibre starts its worker from a file of its own, and a worker may not be
  // loaded from another site; one that only imports it may.
  const workerUrl = import.meta.resolve('maplibre-gl/worker');
  setWorkerUrl(URL.createObjectURL(new Blob([`import ${JSON.stringify(workerUrl)}`], { type: 'text/javascript' })));
  map = new MapLibreMap({
    container: 'map',
    style: 'https://tiles.openfreemap.org/styles/bright',
    center: [-157.5, 20.6],
    zoom: 6,
    // Read from directly overhead, so the camera pans and zooms and does
    // nothing else. See ADR-0006.
    maxPitch: 0,
    pitchWithRotate: false,
    rollEnabled: false,
    dragRotate: false,
    touchPitch: false,
    pixelRatio: Math.min(window.devicePixelRatio || 1, maxPixelRatio),
  });
  void map.once('load', () => {
    regionsReady = true;
    renderRegions();
  });
  wireMapGestures();
  map.on('zoom', updateCrowding);

  const data = await fetchGetMap();
  pins = data.pins;
  pinOrder = data.order;
  summary = data.summary;
  setRegions(data.regions);
  initSidebar({
    onSelectCard: pinId => togglePin(pinId, 'card'),
    onEditPin: pinId => {
      const pin = pins.find(candidate => candidate.id === pinId);
      if (pin) openEditDialog(pin);
    },
    onReorderGroup: groupIds => void reorderPinsInList(groupIds),
    onOpenLink: openLink,
    onToggle: () => map.resize(),
    onSelectRegion: regionId => selectRegion(regionId),
    onActiveRegionChange: regionId => setActiveRegion(regionId),
  });
  renderCategoryOptions();
  renderSummary();
  render();
  renderRegions();
  setSidebarOpen(!isNarrowViewport() && pins.length > 0);
  fitToPins();
  wireEvents();
  initSubmit(slug, stopDroppingPin);
  onDraftChange(() => showChangeCount(draftChanges().changes.length));
  showChangeCount(draftChanges().changes.length);
  if (draft.restored) flashStatus('Picked up where you left off. Your changes are kept in this browser.');
}

function openLink(url) {
  window.open(url, '_blank', 'noopener');
}
/** Everything the Map answers a gesture with, and so nothing a Preview does. */
function wireMapGestures() {
  // Pinch keeps zooming but stops rotating. Note this leaves the handler
  // enabled: MapLibre only claims the browser's touch gestures — the
  // `touch-action: none` that stops the host scrolling instead of panning —
  // while both pinch-zoom and drag-pan are on, so turning pinch off wholesale
  // would hand pinch back to the browser.
  map.touchZoomRotate.disableRotation();
  for (const name of disabledGestureHandler) {
    map._handlers._handlersById[name]?.disable();
  }
  // The Sidebar takes the left edge, so the zoom controls keep the right. With
  // nothing left to rotate, the compass would only ever point north.
  map.addControl(new NavigationControl({ showCompass: false }));
  map.on('click', ev => {
    if (droppingPin) {
      stopDroppingPin();
      openNewPinDialog({ lat: ev.lngLat.lat, lng: ev.lngLat.lng });
      return;
    }
    // Tracing: every click is a corner, wherever it lands — including on
    // another Region, which is why this is asked before that is.
    if (regionDraft) {
      if (!regionDraft.regionId)
        addRegionVertex(ev.lngLat.wrap());
      return;
    }
    // A click that lands on a Region selects it and stops here. It has to stop
    // here: falling through would light-dismiss the Sidebar on a phone, closing
    // the very panel the tap was meant to scroll. It is answered from the
    // polygons rather than from a layer query, so it needs no layer to exist and
    // agrees with Pin membership by construction.
    const hit = regionAtLocation(ev.lngLat, regions);
    if (hit) {
      if (!isNarrowViewport())
        setSidebarOpen(true);
      selectRegion(hit.id);
      return;
    }
    // Light-dismiss: where the Sidebar overlays the Map, the exposed strip of
    // Map is the quickest way to get the rest of it back.
    if (isNarrowViewport() && isSidebarOpen())
      setSidebarOpen(false);
  });
}
// --- Regions -----------------------------------------------------------------
/** Takes the Map's Regions and the colours their names ask for. */
function setRegions(next) {
  regions = next;
  regionColorByName = regionColors(regions);
}
/** A new outline or a moved Pin can change which section Pins are filed in. */
async function rereadPins() {
  ({ pins, order: pinOrder } = await fetchGetMap());
}
/**
 * Draws every Region: a translucent fill and an outline from one GeoJSON source
 * beneath the markers, and a DOM label at each polygon's middle. Safe to call
 * at any time — the labels are DOM and need no style, and the source waits
 * behind {@link regionsReady}, which is what stops the first `addSource` from
 * running ahead of the style and throwing.
 */
function renderRegions() {
  renderRegionShapes();
  renderRegionLabels();
}
function regionFeatures() {
  const features = [];
  for (const region of regions) {
    // The Region being reshaped is drawn from the draft instead, so the ring the
    // reader is dragging is the only one on screen.
    if (region.id === regionDraft?.regionId)
      continue;
    features.push({
      type: 'Feature',
      properties: {
        color: regionColorByName.get(region.name) ?? uncategorizedColor,
        active: region.id === activeRegionId,
      },
      geometry: { type: 'Polygon', coordinates: [regionRing(region.polygon)] },
    });
  }
  const vertices = regionDraft?.vertices;
  if (vertices && vertices.length >= 2) {
    features.push({
      type: 'Feature',
      properties: { color: selectedMarkerColor, active: true },
      geometry: vertices.length >= 3
        ? { type: 'Polygon', coordinates: [regionRing(vertices)] }
        : {
          type: 'LineString',
          coordinates: vertices.map(v => [v.lng, v.lat]),
        },
    });
  }
  return features;
}
function renderRegionShapes() {
  if (!regionsReady)
    return;
  const data = { type: 'FeatureCollection', features: regionFeatures() };
  const source = map.getSource(regionSourceId);
  if (source) {
    source.setData(data);
    return;
  }
  map.addSource(regionSourceId, { type: 'geojson', data });
  map.addLayer({
    id: regionFillLayerId,
    type: 'fill',
    source: regionSourceId,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: {
      'fill-color': ['get', 'color'],
      'fill-opacity': ['case', ['get', 'active'], 0.24, 0.12],
    },
  });
  map.addLayer({
    id: regionLineLayerId,
    type: 'line',
    source: regionSourceId,
    paint: { 'line-color': ['get', 'color'], 'line-width': 2 },
  });
}
/**
 * A Region's name at the middle of its polygon, as a DOM marker rather than a
 * symbol layer for the reason a Pin's label is one: a symbol layer needs glyphs
 * from the style's font stack, and a font name the style does not have fails
 * silently — no labels, no error, nothing in the console. A DOM marker is also a
 * real click target, and is themed by the CSS that already exists.
 */
function renderRegionLabels() {
  for (const label of regionLabels.values())
    label.remove();
  regionLabels.clear();
  for (const region of regions) {
    if (region.id === regionDraft?.regionId)
      continue;
    const element = document.createElement('div');
    element.className = 'region-label';
    element.textContent = region.name;
    element.style.borderColor =
      regionColorByName.get(region.name) ?? uncategorizedColor;
    element.addEventListener('click', ev => {
      ev.stopPropagation();
      if (!isNarrowViewport())
        setSidebarOpen(true);
      selectRegion(region.id);
    });
    const at = regionCentroid(region);
    regionLabels.set(region.id, new Marker({ element, anchor: 'center' })
      .setLngLat([at.lng, at.lat])
      .addTo(map));
  }
}
/**
 * Makes a Region the one the tour is on — or, with none, the whole Map — and
 * narrows what the Map draws to match. It does not rebuild the Sidebar: the tour
 * moves every few hundred pixels of scroll, and a rebuild would throw away the
 * position the reader is scrolling from.
 */
function setActiveRegion(id, fit = true) {
  if (id === activeRegionId)
    return;
  activeRegionId = id;
  selectedPinId = resolveSelection(selectedPinId, mapVisiblePins());
  renderMarkers(mapVisiblePins());
  setSelectedCard(selectedPinId);
  setActiveRegionSection(id);
  renderRegionShapes();
  if (fit)
    fitToPins(true);
}
/**
 * A click on a Region's heading, label or polygon. Selecting the active Region
 * again lets go of it, as it does for a Pin, so there is always a way back out
 * to the whole Map. The Sidebar is scrolled to it too: this is the app
 * scrolling, and the tour ignores that.
 */
function selectRegion(id) {
  const next = id === activeRegionId ? undefined : id;
  setActiveRegion(next);
  if (next)
    scrollRegionIntoView(next);
}
function enterRegionFace() {
  document.body.classList.add('tracing-region');
  regionUndoBtn.hidden = !!regionDraft?.regionId;
  setStatus(regionDraft?.regionId ? reshapeInstruction : traceInstruction);
  renderRegionDraft();
}
/** Leaves the face, and with it whatever was half traced. */
function endRegionDraft() {
  document.body.classList.remove('tracing-region');
  regionDraft = undefined;
  clearVertexMarkers();
  setStatus('');
  renderRegions();
}
function clearVertexMarkers() {
  for (const marker of regionVertexMarkers)
    marker.remove();
  regionVertexMarkers = [];
}
/**
 * Starts tracing a new Region, or — given an id — reshaping an existing one,
 * which re-enters the same face with its vertices as draggable handles.
 */
function beginRegionDraft(regionId) {
  const existing = regions.find(region => region.id === regionId);
  regionDraft = {
    regionId: existing?.id,
    vertices: existing ? existing.polygon.map(v => ({ ...v })) : [],
  };
  if (existing) {
    map.fitBounds(areaBounds(regionBounds(existing)), {
      padding: fitPadding,
      duration: 0,
    });
  }
  setToolbarFace('region');
}
function addRegionVertex(at) {
  const draft = regionDraft;
  if (!draft)
    return;
  if (draft.vertices.length >= RegionVertexMaxCount) {
    flashStatus(`A region can have at most ${RegionVertexMaxCount} points.`, traceInstruction);
    return;
  }
  draft.vertices.push({ lat: at.lat, lng: at.lng });
  renderRegionDraft();
}
function undoRegionVertex() {
  if (!regionDraft || regionDraft.regionId)
    return;
  regionDraft.vertices.pop();
  renderRegionDraft();
}
/** Redraws the ring, its handles, and which of the face's buttons are live. */
function renderRegionDraft() {
  clearVertexMarkers();
  const draft = regionDraft;
  if (draft) {
    const reshaping = !!draft.regionId;
    draft.vertices.forEach((vertex, index) => {
      regionVertexMarkers.push(createVertexMarker(vertex, index, reshaping));
    });
    regionUndoBtn.disabled = draft.vertices.length === 0;
    // A reshape is written a handle at a time, so there is nothing left for
    // Done to save; a new ring is not a Region until it has enough corners.
    regionDoneBtn.disabled =
      !reshaping && draft.vertices.length < RegionVertexMinCount;
  }
  renderRegions();
}
function createVertexMarker(vertex, index, draggable) {
  const element = document.createElement('div');
  element.className = draggable ? 'region-vertex' : 'region-vertex fixed';
  // A click on a handle must not also be a click on the Map, which would add
  // another corner beneath it.
  element.addEventListener('click', ev => ev.stopPropagation());
  const marker = new Marker({ element, draggable })
    .setLngLat([vertex.lng, vertex.lat])
    .addTo(map);
  if (draggable) {
    marker.on('drag', () => {
      const at = marker.getLngLat().wrap();
      const draft = regionDraft;
      if (draft)
        draft.vertices[index] = { lat: at.lat, lng: at.lng };
      renderRegionShapes();
    });
    marker.on('dragend', () => void commitReshape(marker));
  }
  return marker;
}
/**
 * Writes a reshaped polygon as soon as a handle is let go, and puts the ring
 * back where it was if the write fails, exactly as {@link movePin} does for a
 * Pin. Membership is geometric, so a Pin the new outline now encloses simply is
 * in the Region: nothing else is written.
 */
async function commitReshape(marker) {
  const draft = regionDraft;
  const region = regions.find(r => r.id === draft?.regionId);
  if (!draft || !region)
    return;
  const at = marker.getLngLat().wrap();
  const index = regionVertexMarkers.indexOf(marker);
  if (index === -1)
    return;
  draft.vertices[index] = { lat: at.lat, lng: at.lng };
  const rsp = await fetchUpdateRegion({ id: region.id, polygon: draft.vertices });
  if (!rsp) {
    draft.vertices = region.polygon.map(v => ({ ...v }));
    renderRegionDraft();
    flashStatus(refusal('Could not reshape the region.'), reshapeInstruction);
    return;
  }
  setRegions(regions.map(r => (r.id === rsp.region.id ? rsp.region : r)));
  await rereadPins();
  render();
  renderRegions();
}
/** Done: a reshape is already saved, and a new ring asks for its name. */
function finishRegionDraft() {
  const draft = regionDraft;
  if (!draft)
    return;
  if (draft.regionId) {
    setToolbarFace('main');
    return;
  }
  if (draft.vertices.length < RegionVertexMinCount)
    return;
  openRegionNameDialog();
}
function openRegionNameDialog(regionId) {
  namingRegionId = regionId;
  regionDialogTitle.textContent = regionId
    ? 'Rename region'
    : 'Name this region';
  regionNameInput.value = regions.find(r => r.id === regionId)?.name ?? '';
  regionDialog.showModal();
  regionNameInput.focus();
  regionNameInput.select();
}
async function saveRegionName() {
  const name = regionNameInput.value.trim();
  if (!name)
    return;
  regionSaveBtn.disabled = true;
  try {
    if (namingRegionId) {
      const rsp = await fetchUpdateRegion({ id: namingRegionId, name });
      if (!rsp) {
        regionNameInput.setCustomValidity(refusal('Could not rename the region.'));
        regionNameInput.reportValidity();
        return;
      }
      setRegions(regions.map(r => (r.id === rsp.region.id ? rsp.region : r)));
  await rereadPins();
      regionDialog.close();
      render();
      renderRegions();
      renderRegionsList();
      return;
    }
    const draft = regionDraft;
    if (!draft) {
      regionDialog.close();
      return;
    }
    const rsp = await fetchAddRegion({ name, polygon: draft.vertices });
    if (!rsp) {
      regionNameInput.setCustomValidity(refusal('Could not add the region.'));
      regionNameInput.reportValidity();
      return;
    }
    setRegions([...regions, rsp.region]);
    await rereadPins();
    regionDialog.close();
    // Leaving the face is what clears the ring it was tracing.
    setToolbarFace('main');
    render();
    renderRegions();
    flashStatus(`Added the region "${rsp.region.name}".`);
  }
  finally {
    regionSaveBtn.disabled = false;
  }
}
function openRegionsDialog() {
  stopDroppingPin();
  setRegionsNote('');
  renderRegionsList();
  regionsDialog.showModal();
}
/** The list of Regions: swatch, name, how many Pins are in it, and what can be done. */
function renderRegionsList() {
  regionsList.replaceChildren();
  regionsEmpty.hidden = regions.length > 0;
  const counts = new Map();
  for (const group of groupPinsByRegion(pins, regions)) {
    if (group.region)
      counts.set(group.region.id, group.pins.length);
  }
  for (const region of sortRegionsOldestFirst(regions)) {
    const item = document.createElement('li');
    const swatch = document.createElement('span');
    swatch.className = 'region-swatch';
    swatch.style.background =
      regionColorByName.get(region.name) ?? uncategorizedColor;
    swatch.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'region-name';
    name.textContent = region.name;
    const count = document.createElement('span');
    count.className = 'region-count';
    count.textContent = countLabel(counts.get(region.id) ?? 0);
    item.append(swatch, name, count, regionAction('Reshape', region.name, () => {
      regionsDialog.close();
      beginRegionDraft(region.id);
    }), regionAction('Rename', region.name, () => openRegionNameDialog(region.id)), regionAction('Delete', region.name, () => void deleteRegion(region)));
    regionsList.append(item);
  }
  const full = regions.length >= RegionMaxCount;
  regionsDrawBtn.disabled = full;
  if (full) {
    setRegionsNote(`A map can have at most ${RegionMaxCount} regions.`);
  }
}
function regionAction(label, regionName, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.setAttribute('aria-label', `${label} ${regionName}`);
  button.addEventListener('click', onClick);
  return button;
}
function setRegionsNote(text) {
  regionsNote.textContent = text;
  regionsNote.hidden = !text;
}
/**
 * Deletes a Region, with no confirmation, as deleting a Pin has none: the Pins
 * inside it are not touched, since membership was never stored, and drawing it
 * again puts everything back.
 */
async function deleteRegion(region) {
  const rsp = await fetchDeleteRegion({ id: region.id });
  if (!rsp) {
    setRegionsNote(refusal(`Could not delete "${region.name}".`));
    return;
  }
  setRegions(regions.filter(r => r.id !== region.id));
  await rereadPins();
  if (activeRegionId === region.id)
    activeRegionId = undefined;
  render();
  renderRegions();
  renderRegionsList();
  // Nothing left to tour, or nothing that held the camera: back to the whole Map.
  if (!regions.length)
    fitToPins(true);
}
function render() {
  // From every Pin, not the visible ones: see {@link categoryColorByName}.
  categoryColorByName = categoryColors(pins);
  // Membership is worked out here, once, from every Pin and every Region, and
  // handed to the Sidebar — which stays pure display and never learns what a
  // polygon is.
  const membership = regions.length ? groupPinsByRegion(pins, regions) : [];
  regionIdByPin = new Map();
  for (const group of membership) {
    if (!group.region)
      continue;
    for (const pin of group.pins)
      regionIdByPin.set(pin.id, group.region.id);
  }
  if (activeRegionId && !regions.some(r => r.id === activeRegionId)) {
    activeRegionId = undefined;
  }
  const visible = filterPins(pins, activeCategory);
  const shown = new Set(visible.map(pin => pin.id));
  const regionGroups = regions.length
    ? membership
      .map(group => ({
      region: group.region,
      pins: group.pins.filter(pin => shown.has(pin.id)),
    }))
      .filter(group => group.region || group.pins.length)
    : undefined;
  pinNumbers = numberPins(visible, regionGroups, pinOrder);
  const onMap = mapVisiblePins();
  const previouslySelected = selectedPinId;
  // Resolved against what the Map shows, so that when the tour narrows the Map
  // a Selected Pin it no longer holds is let go of in both views at once.
  selectedPinId = resolveSelection(selectedPinId, onMap);
  renderMarkers(onMap);
  renderSidebar({
    pins: visible,
    selectedPinId,
    filtered: !!activeCategory,
    categoryColors: categoryColorByName,
    regionGroups,
    regionColors: regionColorByName,
    order: pinOrder,
    numbers: pinNumbers,
    activeRegionId,
  });
  showFilterSwatch();
  // Losing the Selected Pin to a filter or a deletion lands in the same place
  // as letting go of it deliberately: the whole Map.
  if (previouslySelected && !selectedPinId)
    fitToPins(true);
}
/**
 * Applies a group's new order, which the Sidebar has already shown by moving the
 * card, and writes it. Put back if the write fails, the way {@link movePin}
 * treats a drag: the list never stays showing an order the server did not
 * accept.
 */
async function reorderPinsInList(groupIds) {
  const previous = pinOrder;
  pinOrder = reorderGroup(pins, pinOrder, groupIds);
  render();
  const rsp = await fetchSetOrder({ order: pinOrder });
  if (rsp) {
    pinOrder = rsp.order;
    return;
  }
  pinOrder = previous;
  render();
  flashStatus('Could not reorder pins.');
}
/**
 * The Pins the Map draws: the Category filter's, and then — while the tour is
 * on a Region — only that Region's. Composed rather than replaced, so filtering
 * to Cafes and touring the North Side shows the North Side's cafes.
 */
function mapVisiblePins() {
  const visible = filterPins(pins, activeCategory);
  if (!activeRegionId)
    return visible;
  return visible.filter(pin => regionIdByPin.get(pin.id) === activeRegionId);
}
/**
 * Paints the Summary at the top of the Sidebar, and decides whether the block
 * is there at all: a reader who cannot write one and is looking at a Map that
 * has none gets no empty box, while whoever may write one is always offered the
 * control. A Preview never reaches this — `init` returns before the Sidebar
 * exists — which is how ADR-0007 stays true without a check of its own.
 */
function renderSummary() {
  mapSummaryEditBtn.textContent = summary ? 'Edit summary' : 'Add a summary';
  mapSummaryBody.replaceChildren();
  if (summary) {
    mapSummaryBody.append(renderMarkdown(summary, { onOpenLink: openLink }));
  }
}
/**
 * Opens the Summary for editing, showing what is stored rather than what is on
 * screen — the two are the same string, and the rendered one has lost its
 * markup. An armed drop is disarmed on the way in for the reason Import and
 * Export disarm one: the document-level paste listener would otherwise take a
 * paste meant for this field.
 */
function openSummaryDialog() {
  stopDroppingPin();
  summaryText.value = summary ?? '';
  summaryClearBtn.hidden = !summary;
  summaryDialog.showModal();
  summaryText.focus();
}
/**
 * Writes it, and paints what actually landed rather than what was typed — the
 * server trims and may refuse, and the response carries the stored value or
 * nothing at all where it was cleared.
 */
async function saveSummary() {
  summarySaveBtn.disabled = true;
  const rsp = await fetchSetSummary({ summary: summaryText.value });
  summarySaveBtn.disabled = false;
  if (!rsp) {
    summaryText.setCustomValidity(refusal('Could not save the summary.'));
    summaryText.reportValidity();
    return;
  }
  summary = rsp.summary;
  renderSummary();
  summaryDialog.close();
}
/**
 * Frames what the Map is showing, which is what it loads with and what it
 * returns to whenever nothing is selected. That is the Region the tour is on,
 * where it is on one; otherwise every visible Pin *and* every Region, so a Map
 * whose Regions reach past its Pins still opens on all of it. With nothing to
 * frame it falls back to the subreddit's Default Area, and with no area to the
 * whole world the Map was constructed on.
 */
function fitToPins(animate = false) {
  const bounds = framing();
  if (!bounds)
    return;
  map.fitBounds(bounds, {
    padding: fitPadding,
    maxZoom: 14,
    duration: animate ? animationMs() : 0,
  });
}
function framing() {
  const active = regions.find(region => region.id === activeRegionId);
  if (active)
    return areaBounds(regionBounds(active));
  const visible = filterPins(pins, activeCategory);
  let bounds = visible.length ? pinBounds(visible) : undefined;
  for (const region of regions) {
    const extent = areaBounds(regionBounds(region));
    if (!extent)
      continue;
    if (bounds)
      bounds.extend(extent);
    else
      bounds = extent;
  }
  return bounds;
}
/** How long a flight takes: none, for a reader who has asked for less motion. */
function animationMs() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : flightMs;
}
function pinBounds(visible) {
  const bounds = new LngLatBounds();
  for (const pin of visible)
    bounds.extend([pin.location.lng, pin.location.lat]);
  return bounds;
}
/**
 * The Default Area as MapLibre wants it. An area that crosses the antimeridian
 * is stored with its west edge numerically east of its east edge, which is how
 * {@link viewBounds} spells one; MapLibre reads that as a rectangle the other
 * way round, so the east edge is carried past 180 instead — without which a Map
 * of Fiji would open on every longitude except its own.
 */
function areaBounds(area) {
  if (!area)
    return;
  const { west, south, east, north } = area;
  return new LngLatBounds([west, south], [east < west ? east + 360 : east, north]);
}
/**
 * A guide can have over a hundred pins, whose labels zoomed out are a pile of
 * paper over the island. Until there is room they show only for the pin being
 * pointed at or selected.
 */
function updateCrowding() {
  const crowded = markers.size > crowdedPinCount && map.getZoom() < labelZoom;
  document.getElementById('map').classList.toggle('crowded', crowded);
}
function renderMarkers(visible) {
  for (const marker of markers.values())
    marker.remove();
  markers.clear();
  for (const pin of visible)
    markers.set(pin.id, createMarker(pin));
  updateCrowding();
}
function createMarker(pin) {
  const selected = pin.id === selectedPinId;
  // Only the Selected Pin can be moved, so an off-target tap on any other
  // marker can never drag a Pin somewhere by accident.
  const draggable = selected;
  const marker = new Marker({
    color: selected ? selectedMarkerColor : pinColor(pin, categoryColorByName),
    draggable,
  })
    .setLngLat([pin.location.lng, pin.location.lat])
    .addTo(map);
  const element = marker.getElement();
  // The Title travels with the marker: a Map of unlabelled markers says where
  // the Pins are but not which is which, and in a Preview the Sidebar that
  // would otherwise say more isn't there to ask.
  const label = document.createElement('span');
  label.className = selected ? 'pin-label selected' : 'pin-label';
  label.textContent = pin.title;
  element.appendChild(label);
  // Its place in the Sidebar, over the head of the marker.
  const number = pinNumbers.get(pin.id);
  if (number !== undefined) {
    const badge = document.createElement('span');
    badge.className = 'pin-number';
    badge.textContent = `${number}`;
    element.appendChild(badge);
    element.classList.add('numbered');
  }
  // Only what can actually be grabbed says so; everything else stays a click.
  element.style.cursor = draggable ? 'move' : 'pointer';
  // Markers crowd together at the zoom a Pin Card flies to; the selected one
  // has to stay on top of its neighbours to be worth highlighting.
  if (selected)
    element.style.zIndex = '1';
  let dragged = false;
  marker.on('dragstart', () => {
    dragged = true;
  });
  marker.on('dragend', () => {
    void movePin(pin.id, marker);
    // Releasing a drag also fires a click; let that one land first.
    setTimeout(() => {
      dragged = false;
    }, 0);
  });
  element.addEventListener('click', ev => {
    ev.stopPropagation();
    if (dragged)
      return;
    togglePin(pin.id, 'marker');
  });
  return marker;
}
function refreshMarker(pinId) {
  const existing = markers.get(pinId);
  if (!existing)
    return;
  existing.remove();
  const pin = pins.find(candidate => candidate.id === pinId);
  if (pin)
    markers.set(pinId, createMarker(pin));
  else
    markers.delete(pinId);
}
function selectPin(pinId, source) {
  const previousId = selectedPinId;
  selectedPinId = pinId;
  // A card outside the Region the tour is on was chosen. The Map cannot select
  // a Pin it is not drawing, so the tour moves to that Pin's Region (or off
  // Regions, for a Pin in none) rather than leaving the two views to disagree.
  if (pinId && activeRegionId && regionIdByPin.get(pinId) !== activeRegionId) {
    activeRegionId = regionIdByPin.get(pinId);
    renderMarkers(mapVisiblePins());
    setActiveRegionSection(activeRegionId);
    renderRegions();
  }
  // Only the two markers whose appearance changed are rebuilt; the rest of the
  // Map is left alone.
  if (previousId && previousId !== pinId)
    refreshMarker(previousId);
  if (pinId)
    refreshMarker(pinId);
  setSelectedCard(pinId);
  if (!pinId) {
    if (previousId)
      fitToPins(true);
    return;
  }
  const pin = pins.find(candidate => candidate.id === pinId);
  if (!pin)
    return;
  switch (source) {
    case 'card':
      map.flyTo({ center: [pin.location.lng, pin.location.lat], zoom: pinZoom });
      break;
    case 'marker':
    case 'new':
      setSidebarOpen(true);
      scrollPinIntoView(pin.id);
      break;
    case 'drag':
      break;
  }
}
/**
 * Selecting the Selected Pin again lets go of it, from either the Pin Card or
 * the marker, so there is always a way back out to the whole Map.
 */
function togglePin(pinId, source) {
  selectPin(pinId === selectedPinId ? undefined : pinId, source);
}
/**
 * Writes a dragged Pin's new location straight away, putting the marker back
 * where it came from if the write fails.
 */
async function movePin(pinId, marker) {
  const pin = pins.find(candidate => candidate.id === pinId);
  if (!pin)
    return;
  const previousLocation = pin.location;
  const lngLat = marker.getLngLat();
  pin.location = { lat: lngLat.lat, lng: lngLat.lng };
  const rsp = await fetchUpdatePin({ id: pinId, location: pin.location });
  if (rsp) {
    await rereadPins();
    // Membership is geometric, so a Pin dragged across a boundary is in
    // another Region with nothing to update — but its card has to move there.
    if (regions.length &&
      regionIdByPin.get(pin.id) !== regionForPin(rsp.pin, regions)?.id) {
      render();
      scrollPinIntoView(pin.id);
    }
    return;
  }
  pin.location = previousLocation;
  marker.setLngLat([previousLocation.lng, previousLocation.lat]);
  flashStatus(refusal('Could not move pin.'));
}
function renderCategoryOptions() {
  const categories = [
    ...new Set(pins.map(pin => pin.category).filter((c) => !!c)),
  ].sort();
  const previousFilter = categoryFilterSelect.value;
  categoryFilterSelect.innerHTML = '<option value="">All categories</option>';
  categoryOptionsDatalist.innerHTML = '';
  for (const category of categories) {
    const filterOption = document.createElement('option');
    filterOption.value = category;
    filterOption.textContent = category;
    categoryFilterSelect.appendChild(filterOption);
    const datalistOption = document.createElement('option');
    datalistOption.value = category;
    categoryOptionsDatalist.appendChild(datalistOption);
  }
  categoryFilterSelect.value = categories.includes(previousFilter)
    ? previousFilter
    : '';
  activeCategory = categoryFilterSelect.value;
  filterBtn.hidden = categories.length === 0;
  filterBtn.classList.toggle('filtering', !!activeCategory);
  // Nothing left to filter by: the open face would be a lone "All categories"
  // over a toolbar the reader can no longer reach. Only the filter face is
  // dismissed — this runs after every save, and a moderator part-way through
  // framing a Default Area is not doing the thing that emptied it.
  if (filterBtn.hidden && toolbarFace === 'filter')
    setToolbarFace('main');
}
/**
 * Puts the active Category's own colour beside the filter, and takes it away
 * with the filter. Called from {@link render} rather than from wherever the
 * filter changed, so it always reads a {@link categoryColorByName} built from
 * the Pins now on the Map and can never disagree with the markers it describes.
 */
function showFilterSwatch() {
  const color = activeCategory
    ? categoryColorByName.get(activeCategory)
    : undefined;
  filterSwatch.hidden = !color;
  if (color)
    filterSwatch.style.background = color;
}
/**
 * Shows one of the toolbar's faces in place of whichever is showing now. Only
 * ever one of them is in the flow, so the toolbar keeps its one-row height.
 */
function setToolbarFace(face) {
  const previous = toolbarFace;
  if (face === previous)
    return;
  toolbarFace = face;
  toolbarMain.hidden = face !== 'main';
  toolbarRegion.hidden = face !== 'region';
  toolbarFilter.hidden = face !== 'filter';
  // Both modes take the Map over in their own way, and neither survives the
  // other: an armed drop belongs to the main face's Add a Pin, and the
  // instruction the area face wrote over the Map goes with the face.
  if (face !== 'main')
    stopDroppingPin();
  if (previous === 'region')
    endRegionDraft();
  if (face === 'region')
    enterRegionFace();
  // Focus follows the swap, so the keyboard lands on whatever replaced the
  // control it was on rather than falling back to the top of the document.
  if (face === 'region')
    regionCloseBtn.focus();
  else if (face === 'filter')
    categoryFilterSelect.focus();
  else if (previous === 'region' && !regionsBtn.hidden)
    regionsBtn.focus();
  else if (previous === 'filter' && !filterBtn.hidden)
    filterBtn.focus();
}
/**
 * Takes a Map Link pasted onto an armed drop as the Location the click on the
 * Map would have given, and the Title the Owner would have typed. The Map is
 * moved to it first: the Pin is somewhere the Map is almost certainly not
 * looking, and it arrives rather than flies because the dialog covering it
 * opens in the same breath, leaving an animation to play to nobody.
 *
 * A link that cannot be read leaves the drop armed and says why, since the
 * Owner is mid-gesture and clicking the Map is still open to them.
 */
function dropPastedLink(text) {
  // A paste is the gesture the help panel describes, so arriving here is the
  // end of needing to read it — and whatever this says next is said over the
  // Map, behind a modal that would hide it.
  closeLinkHelp();
  const link = parseMapLink(text);
  if (link.kind === 'shortened') {
    flashStatus('A short map link carries no location. Open it, then paste the link it lands on.', dropInstruction);
    return;
  }
  if (link.kind === 'unreadable') {
    flashStatus('No location in that link.', dropInstruction);
    return;
  }
  stopDroppingPin();
  map.jumpTo({
    center: [link.location.lng, link.location.lat],
    zoom: Math.max(map.getZoom(), pinZoom),
  });
  openNewPinDialog(link.location, link.title);
}
/** Puts a message over the Map until something replaces or clears it. */
function setStatus(text) {
  if (statusTimeout)
    clearTimeout(statusTimeout);
  statusTimeout = undefined;
  writeStatus(text);
}
/**
 * Writes what the status line says and decides what it carries beside the
 * words. The pill hides itself when there is nothing to say — it can no longer
 * do that with `:empty`, since the help button lives inside it.
 *
 * The help button appears only alongside {@link dropInstruction}, and only
 * where that instruction mentions pasting at all: it explains the one gesture
 * the Map cannot demonstrate, and a device that was never offered the paste has
 * nothing to be told. See ADR-0015.
 */
function writeStatus(text) {
  mapStatusText.textContent = text;
  mapStatus.hidden = !text;
  mapStatusHelp.hidden = !canPasteMapLink || text !== dropInstruction;
}
/**
 * Reports something that has already finished happening, which nothing later
 * will clear — so it clears itself. Where the Map was in the middle of saying
 * something standing, `thenShow` is what it goes back to saying; a mode that
 * ends before the timer does clears it through {@link setStatus}, so the
 * standing message cannot outlive the mode it belongs to.
 */
function flashStatus(text, thenShow = '') {
  setStatus(text);
  statusTimeout = setTimeout(() => {
    writeStatus(thenShow);
    statusTimeout = undefined;
  }, flashStatusMs);
}
function openEditDialog(pin) {
  editingPinId = pin.id;
  pendingImageDataUrl = undefined;
  removeImage = false;
  pinDialogTitle.textContent = 'Edit Pin';
  pinTitleInput.value = pin.title;
  pinCategoryInput.value = pin.category ?? '';
  pinDescriptionInput.value = pin.description ?? '';
  pinLinkInput.value = pin.link ?? '';
  pinImageInput.value = '';
  pinImagePreview.hidden = !pin.imageUrl;
  if (pin.imageUrl)
    pinImagePreview.src = pin.imageUrl;
  pinRemoveImageBtn.hidden = !pin.imageUrl;
  pinDeleteBtn.hidden = false;
  setPinNote('');
  pinDialog.showModal();
}
function openNewPinDialog(location, title) {
  editingPinId = undefined;
  editingLocation = location;
  pendingImageDataUrl = undefined;
  removeImage = false;
  pinDialogTitle.textContent = 'New Pin';
  pinForm.reset();
  // A Map Link arrives already knowing what the place is called; a click on the
  // Map does not. Either way the Title is the Owner's, and this one is offered
  // in the field they were going to type it in rather than saved behind their
  // back.
  if (title)
    pinTitleInput.value = title;
  pinImagePreview.hidden = true;
  pinRemoveImageBtn.hidden = true;
  pinDeleteBtn.hidden = true;
  // A dropped Pin isn't a Pin until it is saved, so it has a marker but no Pin
  // Card until then.
  pendingMarker = new Marker({ color: '#888' })
    .setLngLat([location.lng, location.lat])
    .addTo(map);
  setPinNote('');
  pinDialog.showModal();
  pinTitleInput.focus();
}
function closePinDialog() {
  pendingMarker?.remove();
  pendingMarker = undefined;
  editingPinId = undefined;
  editingLocation = undefined;
  pendingImageDataUrl = undefined;
  removeImage = false;
  pinForm.reset();
  // Reached both ways round: as the reason the dialog is closing, and as the
  // `close` event it fires on the way. Closing a closed dialog does nothing,
  // which is what makes the second pass harmless.
  if (pinDialog.open)
    pinDialog.close();
}
async function savePin() {
  const title = pinTitleInput.value.trim();
  if (!title)
    return;
  const category = pinCategoryInput.value.trim();
  const description = pinDescriptionInput.value.trim();
  const link = pinLinkInput.value.trim();
  if (editingPinId) {
    // No location: a Pin is moved by dragging its marker, never by this form.
    const req = {
      id: editingPinId,
      title,
      category,
      description,
      link,
    };
    if (pendingImageDataUrl)
      req.imageDataUrl = pendingImageDataUrl;
    else if (removeImage)
      req.removeImage = true;
    const rsp = await fetchUpdatePin(req);
    if (!rsp) {
      setPinNote(refusal('Could not save.'));
      return;
    }
    const index = pins.findIndex(pin => pin.id === editingPinId);
    if (index !== -1)
      pins[index] = rsp.pin;
    const savedId = rsp.pin.id;
    renderCategoryOptions();
    render();
    closePinDialog();
    // A changed Category moves the Pin Card to another group; follow it there
    // rather than leaving the reader looking at the gap it left.
    scrollPinIntoView(savedId);
    return;
  }
  if (!editingLocation)
    return;
  const req = { location: editingLocation, title };
  if (category)
    req.category = category;
  if (description)
    req.description = description;
  if (link)
    req.link = link;
  if (pendingImageDataUrl)
    req.imageDataUrl = pendingImageDataUrl;
  const rsp = await fetchAddPin(req);
  if (!rsp) {
    setPinNote(refusal('Could not add pin.'));
    return;
  }
  pins.push(rsp.pin);
  pinOrder.push(rsp.pin.id);
  const addedId = rsp.pin.id;
  renderCategoryOptions();
  render();
  closePinDialog();
  selectPin(addedId, 'new');
}
/**
 * Arms the Pin Drop: the next click on the Map is a Location rather than a
 * selection, and — where there is a keyboard for it — a Map Link pasted with
 * nothing focused is the same answer given a different way.
 */
function startDroppingPin() {
  droppingPin = true;
  addPinBtn.setAttribute('aria-pressed', 'true');
  document.getElementById('map')?.style.setProperty('cursor', 'crosshair');
  setStatus(dropInstruction);
}
function stopDroppingPin() {
  if (!droppingPin)
    return;
  droppingPin = false;
  addPinBtn.setAttribute('aria-pressed', 'false');
  document.getElementById('map')?.style.removeProperty('cursor');
  closeLinkHelp();
  setStatus('');
}
/**
 * How the paste is done, which the instruction over the Map has room to name
 * but not to explain. It opens over the armed drop rather than replacing it:
 * the Owner reads it and pastes, and the drop they armed is still waiting.
 */
function closeLinkHelp() {
  if (linkHelpDialog.open)
    linkHelpDialog.close();
}
/**
 * Opens Import and Export, which are one dialog because they are one idea from
 * either end: the text Export writes is the text Import reads. Both are the
 * whole Map now — its Pins, its Regions and its Summary. See ADR-0022.
 *
 * On a Solo Map, Export needs no round trip: the Map already holds every Pin
 * it is showing — that is what the Sidebar is drawn from — so the text is
 * written from the same array, current by construction. That stops being true
 * on a Collaborative Map, where another Contributor can have added a Pin
 * since this page loaded and this app otherwise never refetches — the one
 * place the no-refetch rule (ADR-0019) would hand back a wrong *document*
 * rather than a merely stale *view*. So this refetches once, on this explicit
 * gesture, before formatting — Owner-only in practice, since Export already
 * is.
 *
 * An armed drop is disarmed on the way in. The document-level paste listener is
 * live while one is armed and would take a paste meant for the Import field,
 * feeding an Export to `parseMapLink` and refusing it as an unreadable Map Link.
 */
async function openPinsIo() {
  stopDroppingPin();
  pinsIoExportText.value = formatMapFile(pins, regions, summary, pinOrder);
  pinsIoImportText.value = '';
  setPinsIoNote('');
  pinsIoDialog.showModal();
}
/**
 * Copies the Export. A web view is a sandboxed frame and may refuse both ways
 * of writing to the clipboard, so this says which of the two happened rather
 * than reporting a success it did not have — and either way the field is
 * selectable and left selected, so the Owner can always finish the copy
 * themselves.
 */
async function copyExport() {
  await copyField(pinsIoExportText, setPinsIoNote);
}
async function copyField(field, setNote) {
  field.focus();
  field.select();
  try {
    await navigator.clipboard.writeText(field.value);
    setNote(`Copied ${countLabel(pins.length)}.`);
    return;
  }
  catch {
    // Falls through to the older gesture, which some sandboxes still allow.
  }
  if (document.execCommand('copy')) {
    setNote(`Copied ${countLabel(pins.length)}.`);
    return;
  }
  setNote('Could not copy for you — the text is selected, so press ⌘C or Ctrl+C.', true);
}
function regionCountLabel(count) {
  return count === 1 ? '1 region' : `${count} regions`;
}
function countLabel(count) {
  return count === 1 ? '1 pin' : `${count} pins`;
}
/** What the dialog has to say about the last thing tried in it. */
function setPinsIoNote(text, isError = false) {
  pinsIoNote.textContent = text;
  pinsIoNote.classList.toggle('error', isError && !!text);
}
function setPinNote(text) {
  pinNote.textContent = text;
}
async function deleteEditingPin() {
  if (!editingPinId) return;
  await fetchDeletePin({ id: editingPinId });
  pins = pins.filter(pin => pin.id !== editingPinId);
  pinOrder = pinOrder.filter(id => id !== editingPinId);
  renderCategoryOptions();
  // A deleted Pin can't stay selected; render() drops it.
  render();
  closePinDialog();
}
/** Applies a pasted Export: its Pins add, and a Summary and Regions replace. */
async function importMap() {
  const read = parseMapFile(pinsIoImportText.value);
  if ('error' in read) {
    setPinsIoNote(read.error, true);
    return;
  }
  const replacing = [];
  if (read.summary !== undefined && summary) replacing.push('the summary');
  if (read.regions !== undefined) replacing.push(regions.length === 1 ? 'the region' : `all ${regions.length} regions`);
  if (replacing.length && !confirm(`This import will replace ${replacing.join(' and ')}. Its pins are added to the ones already here.`)) return;

  const rsp = await fetchImportMap(read);
  if (!rsp) {
    setPinsIoNote(refusal('That could not be imported.'), true);
    return;
  }
  pins = rsp.pins;
  pinOrder = rsp.order;
  summary = rsp.summary;
  setRegions(rsp.regions);
  renderSummary();
  renderCategoryOptions();
  // Nothing selected is what frames the whole Map.
  selectedPinId = undefined;
  render();
  renderRegions();
  setSidebarOpen(!isNarrowViewport() && pins.length > 0);
  fitToPins(true);
  pinsIoDialog.close();
  flashStatus(importedLabel(rsp, read.droppedImages));
}
function importedLabel({ added, replaced }, droppedImages) {
  const parts = [`Added ${countLabel(added)}.`];
  const over = [replaced.summary && 'the summary', replaced.regions && regionCountLabel(replaced.regions)].filter(Boolean);
  if (over.length) parts.push(`Replaced ${over.join(' and ')}.`);
  if (droppedImages) {
    parts.push(`${droppedImages === 1 ? 'One image was' : `${droppedImages} images were`} left out: only photos from this site can be carried over.`);
  }
  return parts.join(' ');
}
/** Opens the print page, which finds the map waiting for it in storage. */
function openPrint() {
  stopDroppingPin();
  const text = formatMapFile(pins, regions, summary, pinOrder);
  try {
    localStorage.setItem('map-draft-print', text);
  } catch {
    // No room for the photos: the page asks for a pasted export instead.
    localStorage.removeItem('map-draft-print');
  }
  window.open('print.html', '_blank');
}
function wireEvents() {
  printBtn.addEventListener('click', () => openPrint());

  mapSummaryEditBtn.addEventListener('click', () => openSummaryDialog());
  summaryText.addEventListener('input', () => summaryText.setCustomValidity(''));
  summaryForm.addEventListener('submit', ev => {
    ev.preventDefault();
    void saveSummary();
  });
  summaryCancelBtn.addEventListener('click', () => summaryDialog.close());
  summaryClearBtn.addEventListener('click', () => {
    summaryText.value = '';
    void saveSummary();
  });

  regionsBtn.addEventListener('click', () => openRegionsDialog());
  regionsCloseBtn.addEventListener('click', () => regionsDialog.close());
  regionsDrawBtn.addEventListener('click', () => {
    regionsDialog.close();
    beginRegionDraft();
  });
  regionCloseBtn.addEventListener('click', () => setToolbarFace('main'));
  regionUndoBtn.addEventListener('click', () => undoRegionVertex());
  regionDoneBtn.addEventListener('click', () => finishRegionDraft());
  regionNameInput.addEventListener('input', () => regionNameInput.setCustomValidity(''));
  regionForm.addEventListener('submit', ev => {
    ev.preventDefault();
    void saveRegionName();
  });
  regionCancelBtn.addEventListener('click', () => regionDialog.close());

  filterBtn.addEventListener('click', () => setToolbarFace('filter'));
  filterCloseBtn.addEventListener('click', () => setToolbarFace('main'));
  toolbarFilter.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') setToolbarFace('main');
  });
  categoryFilterSelect.addEventListener('change', () => {
    activeCategory = categoryFilterSelect.value;
    filterBtn.classList.toggle('filtering', !!activeCategory);
    render();
  });

  addPinBtn.addEventListener('click', () => {
    if (droppingPin) stopDroppingPin();
    else startDroppingPin();
  });
  mapStatusHelp.addEventListener('click', () => linkHelpDialog.showModal());
  linkHelpCloseBtn.addEventListener('click', () => linkHelpDialog.close());

  // Escape cancels whatever the Map is waiting for, unless a dialog opened over
  // it is what the key was meant to close.
  document.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape') return;
    if (toolbarFace === 'region' && !regionDialog.open) setToolbarFace('main');
    if (droppingPin && !linkHelpDialog.open) stopDroppingPin();
  });
  // The other way to answer an armed drop: a Map Link pasted with nothing
  // focused. See ADR-0015.
  document.addEventListener('paste', ev => {
    if (!droppingPin) return;
    const pasted = ev.clipboardData?.getData('text');
    if (!pasted?.trim()) return;
    // Otherwise the browser would paste the URL into the Title field as well,
    // which has just been focused.
    ev.preventDefault();
    dropPastedLink(pasted);
  });

  pinImageInput.addEventListener('change', async () => {
    const file = pinImageInput.files?.[0];
    if (!file) return;
    const editing = editingPinId;
    pinSaveBtn.disabled = true;
    const dataUrl = await shrinkImage(file).catch(() => undefined);
    pinSaveBtn.disabled = false;
    if (!pinDialog.open || editing !== editingPinId) return;
    if (!dataUrl) {
      pinImageInput.value = '';
      setPinNote('That image could not be read. Try a JPEG or PNG.');
      return;
    }
    setPinNote('');
    pendingImageDataUrl = dataUrl;
    removeImage = false;
    pinImagePreview.src = dataUrl;
    pinImagePreview.hidden = false;
    pinRemoveImageBtn.hidden = false;
  });
  pinRemoveImageBtn.addEventListener('click', () => {
    pendingImageDataUrl = undefined;
    removeImage = true;
    pinImageInput.value = '';
    pinImagePreview.hidden = true;
    pinRemoveImageBtn.hidden = true;
  });
  pinForm.addEventListener('submit', ev => {
    ev.preventDefault();
    void savePin();
  });
  pinCancelBtn.addEventListener('click', () => closePinDialog());
  // Escape closes the dialog without passing through Cancel, so the tidying up
  // hangs off the dialog.
  pinDialog.addEventListener('close', () => closePinDialog());
  pinDeleteBtn.addEventListener('click', () => void deleteEditingPin());

  pinsIoBtn.addEventListener('click', () => void openPinsIo());
  pinsIoCopyBtn.addEventListener('click', () => void copyExport());
  pinsIoAddBtn.addEventListener('click', () => void importMap());
  pinsIoCloseBtn.addEventListener('click', () => pinsIoDialog.close());
  pinsIoDialog.addEventListener('close', () => {
    pinsIoImportText.value = '';
    setPinsIoNote('');
  });
}

void init();
