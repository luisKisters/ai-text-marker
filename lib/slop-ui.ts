/** The three marking styles. One CSS and one box structure serve the page overlay and the side panel previews. */
export type SlopStyle = 'outline' | 'slime' | 'reticle';

export const SLOP_STYLES: { id: SlopStyle; name: string; blurb: string }[] = [
  { id: 'outline', name: 'Outline', blurb: 'Purple rounded box, pill label' },
  { id: 'slime', name: 'Slime', blurb: 'Green box, faint tint, stamp label' },
  { id: 'reticle', name: 'Reticle', blurb: 'Corner brackets, score gauge, amber tab' },
];

export const DEFAULT_STYLE: SlopStyle = 'outline';

export function normalizeStyle(value: unknown): SlopStyle {
  return SLOP_STYLES.some((s) => s.id === value) ? (value as SlopStyle) : DEFAULT_STYLE;
}

export const percent = (score: number): number => Math.round(score * 100);

export function labelFor(style: SlopStyle, score: number): string {
  return style === 'slime' ? `SLOP · ${percent(score)}%` : `SLOP ${percent(score)}%`;
}

/**
 * Scoped to `[data-style]` ancestors. The box never covers text: it is a border (and a faint tint for Slime) around
 * the block, and the label hangs on the bottom edge over the box's bottom padding.
 */
export const SLOP_CSS = `
.aitm-box { position: absolute; left: 0; top: 0; box-sizing: border-box; pointer-events: none; --p: 0.93; }
.aitm-label { position: absolute; right: 8px; bottom: 0; transform: translateY(50%); white-space: nowrap;
  font: 600 11px/1 system-ui, -apple-system, 'Segoe UI', sans-serif; pointer-events: none; }
.aitm-corner, .aitm-gauge { display: none; }

/* The ring is an inset shadow, not a border: Chrome rounds a 1.5px border down to 1px on 1x screens. */
[data-style='outline'] .aitm-box { box-shadow: inset 0 0 0 1.5px #8b5cf6; border-radius: 8px; }
[data-style='outline'] .aitm-label { background: #8b5cf6; color: #fff; padding: 3px 8px; border-radius: 999px;
  letter-spacing: 0.02em; box-shadow: 0 1px 4px rgba(15, 14, 20, 0.35); }

[data-style='slime'] .aitm-box { box-shadow: inset 0 0 0 1.5px #84cc16; border-radius: 6px; background: rgba(132, 204, 22, 0.07); }
[data-style='slime'] .aitm-label { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-weight: 700;
  background: #10170a; color: #bef264; border: 1px solid #84cc16; padding: 3px 7px; border-radius: 3px;
  letter-spacing: 0.08em; transform: translateY(50%) rotate(-2deg); }

[data-style='reticle'] .aitm-box { box-shadow: none; }
[data-style='reticle'] .aitm-corner { display: block; position: absolute; width: 14px; height: 14px; border: 0 solid #ffb020; }
[data-style='reticle'] .aitm-corner.tl { left: 0; top: 0; border-top-width: 2px; border-left-width: 2px; border-top-left-radius: 3px; }
[data-style='reticle'] .aitm-corner.tr { right: 0; top: 0; border-top-width: 2px; border-right-width: 2px; border-top-right-radius: 3px; }
[data-style='reticle'] .aitm-corner.bl { left: 0; bottom: 0; border-bottom-width: 2px; border-left-width: 2px; border-bottom-left-radius: 3px; }
[data-style='reticle'] .aitm-corner.br { right: 0; bottom: 0; border-bottom-width: 2px; border-right-width: 2px; border-bottom-right-radius: 3px; }
[data-style='reticle'] .aitm-gauge { display: block; position: absolute; left: -8px; top: 0; bottom: 0; width: 3px;
  border-radius: 2px; background: rgba(255, 176, 32, 0.22); }
[data-style='reticle'] .aitm-gauge::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0;
  height: calc(var(--p) * 100%); background: #ffb020; border-radius: 2px; }
[data-style='reticle'] .aitm-label { right: 0; bottom: -8px; transform: none; background: #ffb020; color: #1a1206;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-weight: 700; letter-spacing: 0.06em;
  padding: 4px 9px; clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px)); }

@media print { .aitm-box { display: none; } }
`;

/** One box: border, reticle parts and the label. The caller positions and sizes it. */
export function createBox(doc: Document): HTMLElement {
  const box = doc.createElement('div');
  box.className = 'aitm-box';
  for (const corner of ['tl', 'tr', 'bl', 'br']) {
    const el = doc.createElement('span');
    el.className = `aitm-corner ${corner}`;
    box.appendChild(el);
  }
  const gauge = doc.createElement('span');
  gauge.className = 'aitm-gauge';
  box.appendChild(gauge);
  const label = doc.createElement('span');
  label.className = 'aitm-label';
  box.appendChild(label);
  return box;
}

export function setBoxScore(box: HTMLElement, style: SlopStyle, score: number): void {
  const label = box.querySelector<HTMLElement>('.aitm-label');
  const text = labelFor(style, score);
  if (label && label.textContent !== text) label.textContent = text;
  box.style.setProperty('--p', String(Math.min(1, Math.max(0, score))));
}
