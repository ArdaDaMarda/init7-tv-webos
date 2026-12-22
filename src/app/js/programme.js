// The full details of one programme, shared by the banner (Programme details) and the guide's details window.
import { creditsText, metaParts } from './details.js';
import { esc } from './util.js';

const MAX_HEIGHT = 1000; // the panel's largest height on the 1080 px screen

// Facts, cast and the whole description; only what the programme has.
export function detailsHtml(p) {
  const meta = metaParts(p).join(' · ');
  const credits = creditsText(p.credits);
  return `
    ${meta ? `<div class="b-meta">${esc(meta)}</div>` : ''}
    ${credits ? `<div class="b-credits">${esc(credits)}</div>` : ''}
    ${p.desc ? `<div class="b-desc">${esc(p.desc)}</div>` : ''}`;
}

// The panel grows with its description. One that would not fit on the screen gets a smaller font, and only if that is
// still too long, it ends in "…".
export function fitDescription(panel) {
  const desc = panel.querySelector('.b-desc');
  if (!desc || !(panel.offsetHeight > MAX_HEIGHT)) return;
  desc.classList.add('long');
  const over = panel.offsetHeight - MAX_HEIGHT;
  if (over <= 0) return;
  const line = parseFloat(getComputedStyle(desc).lineHeight);
  desc.style.webkitLineClamp = String(Math.max(1, Math.floor((desc.offsetHeight - over) / line)));
}
