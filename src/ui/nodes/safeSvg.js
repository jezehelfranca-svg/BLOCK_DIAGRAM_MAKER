import { sanitizeSvgMarkup } from '../../core/svgSanitizer.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const cache = new Map();
const MAX_CACHE = 600;

/**
 * Sanitise symbol artwork (inner SVG markup + viewBox) through the strict allow-list sanitizer before it is
 * ever handed to dangerouslySetInnerHTML. Results (including failures) are memoised.
 * @returns {{ svg: string, viewBox: string } | null}
 */
export function safeSymbol(svg, viewBox = '0 0 64 64') {
  if (typeof svg !== 'string' || !svg) return null;
  const key = `${viewBox}\u0000${svg}`;
  if (cache.has(key)) return cache.get(key);
  let result = null;
  try {
    const clean = sanitizeSvgMarkup(`<svg xmlns="${SVG_NS}" viewBox="${String(viewBox).replace(/"/g, '')}">${svg}</svg>`);
    result = { svg: clean.svg, viewBox: clean.viewBox };
  } catch {
    result = null;
  }
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, result);
  return result;
}
