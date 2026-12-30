// What submitted text may contain. The rules that count are the ones in
// _tools/apply_changes.rb, which refuses a whole submission over one bad field;
// these are the same ones, asked early enough for the person to fix it.

export const TITLE_MAX = 200;
export const CATEGORY_MAX = 60;
export const DESCRIPTION_MAX = 2000;
export const SUMMARY_MAX = 4000;
export const LINK_MAX = 2000;
export const REGION_NAME_MAX = 60;

/** A one-line label's problem, or nothing: titles, categories, region names. */
export function labelProblem(text, what, max) {
  if (text.length > max) return `${what} can be at most ${max} characters.`;
  if (/[<>"]/.test(text)) return `${what} can't contain < > or " characters.`;
  if (/\{[{%:]/.test(text)) return `${what} can't contain template code.`;
}

/** The same for Markdown: descriptions and the summary. */
export function markdownProblem(text, what, max) {
  if (text.length > max) return `${what} can be at most ${max} characters.`;
  if (/<[a-z/!?]/i.test(text)) return `${what} can't contain HTML.`;
  if (/\{[{%:]/.test(text)) return `${what} can't contain template code.`;
  if (text.includes('![')) return `${what} can't embed images. Use the image field.`;
  const targets = [
    ...text.matchAll(/\]\(\s*([^)\s]*)/g),
    ...text.matchAll(/^\s*\[[^\]]+\]:\s*(\S*)/gm),
  ].map(match => match[1]);
  if (!targets.every(target => /^https?:\/\//i.test(target))) {
    return 'Links in the text have to start with http:// or https://.';
  }
}

export function linkProblem(link) {
  if (link.length > LINK_MAX || !/^https?:\/\/[^\s"'<>`{}\\]+$/i.test(link)) {
    return 'That link is not a plain http or https address.';
  }
}

export function locationProblem({ lat, lng }) {
  if (!(lat >= 18 && lat <= 29 && lng >= -179 && lng <= -154)) {
    return 'That spot is not in Hawaii.';
  }
}
