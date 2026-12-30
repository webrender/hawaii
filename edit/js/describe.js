// A list of changes in words: for the person about to send them, and for the
// pull request they become. Shared with _tools/worker, so nothing here may
// touch the page.

const fieldNames = {
  title: 'title',
  coords: 'location',
  category: 'category',
  description: 'description',
  links: 'link',
  image: 'image',
  region: 'region',
};

/** @returns {string[]} one plain-text line per change */
export function describeChanges(changes) {
  return changes.map(describe);
}

function describe(change) {
  const title = change.pin?.title;
  switch (change.op) {
    case 'pin-add':
      return `Add “${change.set?.title}” to ${change.region}`;
    case 'pin-delete':
      return `Remove “${title}”`;
    case 'pin-update': {
      const set = change.set ?? {};
      if (set.title) {
        const others = fields(set).filter(name => name !== 'title');
        return `Rename “${title}” to “${set.title}”${others.length ? ` and change its ${list(others)}` : ''}`;
      }
      return `Change the ${list(fields(set))} of “${title}”${set.region ? ` (now in ${set.region})` : ''}`;
    }
    case 'order':
      return `Reorder the pins in ${change.region}`;
    case 'region-add':
      return `Add the region “${change.name}”`;
    case 'region-delete':
      return `Remove the region “${change.name}”`;
    case 'region-update':
      if (change.set?.name) {
        return `Rename the region “${change.name}” to “${change.set.name}”${change.set.polygon ? ' and reshape it' : ''}`;
      }
      return `Reshape the region “${change.name}”`;
    case 'summary':
      return change.text ? 'Change the summary' : 'Remove the summary';
    default:
      return 'Unknown change';
  }
}

function fields(set) {
  return Object.keys(set).map(key => fieldNames[key] ?? key);
}

function list(names) {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
