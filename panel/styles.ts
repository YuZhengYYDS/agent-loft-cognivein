/**
 * CogniVein (智脉) Sidebar Panel — Self-contained Studio Loft stylesheet.
 * Uses Agent Loft --loft-* CSS tokens with explicit Light & Dark harmony and zero external assets.
 * Engineered specifically for 320–420px right-sidebar width with zero horizontal overflow.
 */

export const PANEL_STYLE_ID = 'cognivein-sidebar-styles'

export const PANEL_STYLES = `
:root,
html.dark,
[data-theme="dark"] {
  --cv-lane-teal: #2dd4bf;
  --cv-lane-teal-soft: rgba(45, 212, 191, 0.16);
  --cv-lane-indigo: #818cf8;
  --cv-lane-indigo-soft: rgba(129, 140, 248, 0.16);
  --cv-lane-emerald: #34d399;
  --cv-lane-emerald-soft: rgba(52, 211, 153, 0.16);
  --cv-lane-violet: #c084fc;
  --cv-lane-violet-soft: rgba(192, 132, 252, 0.16);
  --cv-lane-amber: #fbbf24;
  --cv-lane-amber-soft: rgba(251, 191, 36, 0.16);
  --cv-lane-rose: #fb7185;
  --cv-lane-rose-soft: rgba(251, 113, 133, 0.16);
  --cv-success: #34d399;
  --cv-success-soft: rgba(52, 211, 153, 0.14);
  --cv-warning: #fbbf24;
  --cv-warning-soft: rgba(251, 191, 36, 0.15);
  --cv-danger-soft: rgba(248, 113, 113, 0.16);
  --cv-shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.28);
}

html.light,
[data-theme="light"] {
  --cv-lane-teal: #0d9488;
  --cv-lane-teal-soft: rgba(13, 148, 136, 0.12);
  --cv-lane-indigo: #4f46e5;
  --cv-lane-indigo-soft: rgba(79, 70, 229, 0.12);
  --cv-lane-emerald: #059669;
  --cv-lane-emerald-soft: rgba(5, 150, 105, 0.12);
  --cv-lane-violet: #7c3aed;
  --cv-lane-violet-soft: rgba(124, 58, 237, 0.12);
  --cv-lane-amber: #b45309;
  --cv-lane-amber-soft: rgba(180, 83, 9, 0.12);
  --cv-lane-rose: #e11d48;
  --cv-lane-rose-soft: rgba(225, 29, 72, 0.12);
  --cv-success: #059669;
  --cv-success-soft: rgba(5, 150, 105, 0.11);
  --cv-warning: #b45309;
  --cv-warning-soft: rgba(180, 83, 9, 0.11);
  --cv-danger-soft: rgba(220, 38, 38, 0.1);
  --cv-shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.06);
}

*, *::before, *::after {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  min-height: 100%;
  background: var(--loft-background, #111318);
  color: var(--loft-foreground, #e5e7eb);
  font-family: var(--loft-font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  font-size: 12px;
  line-height: 1.45;
  overflow-x: hidden;
  -webkit-font-smoothing: antialiased;
}

.cv-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  width: 100%;
  max-width: 100%;
  overflow-x: hidden;
  background: var(--loft-background, #111318);
  color: var(--loft-foreground, #e5e7eb);
}

/* Header & Navigation */
.cv-header {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--loft-background, #111318);
  border-bottom: 1px solid var(--loft-border, rgba(148, 163, 184, 0.2));
  padding: 10px 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cv-header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.cv-brand {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.cv-brand-mark {
  width: 22px;
  height: 22px;
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  background: var(--loft-card, #181b22);
  border: 1px solid var(--loft-border, rgba(148, 163, 184, 0.24));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--loft-primary, #38bdf8);
}

.cv-brand-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.cv-brand-title {
  font-size: 13px;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--loft-foreground);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cv-brand-sub {
  font-size: 10px;
  color: var(--loft-muted-foreground, #94a3b8);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cv-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

/* Segmented Tabs */
.cv-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: var(--loft-radius, 8px);
  background: var(--loft-muted, rgba(148, 163, 184, 0.1));
  border: 1px solid var(--loft-border, rgba(148, 163, 184, 0.16));
}

.cv-tab-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--loft-muted-foreground, #94a3b8);
  border-radius: calc(var(--loft-radius, 8px) - 2px);
  padding: 5px 6px;
  font-size: 11.5px;
  font-weight: 550;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 0;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.cv-tab-btn:hover {
  color: var(--loft-foreground);
  background: var(--loft-accent, rgba(148, 163, 184, 0.12));
}

.cv-tab-btn.is-active {
  background: var(--loft-card, #1e222b);
  color: var(--loft-card-foreground, var(--loft-foreground));
  border-color: var(--loft-border, rgba(148, 163, 184, 0.24));
  box-shadow: var(--cv-shadow-sm);
}

.cv-tab-count {
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 0 5px;
  min-width: 16px;
  height: 15px;
  line-height: 15px;
  border-radius: 999px;
  background: var(--loft-muted, rgba(148, 163, 184, 0.2));
  color: var(--loft-muted-foreground);
}

.cv-tab-btn.is-active .cv-tab-count {
  background: var(--loft-primary, #38bdf8);
  color: var(--loft-primary-foreground, #090d16);
}

/* Main Body */
.cv-body {
  flex: 1;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

/* Toasts & Banners */
.cv-toasts {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cv-toast {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: var(--loft-radius, 6px);
  border: 1px solid var(--loft-border);
  background: var(--loft-card);
  font-size: 11.5px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.cv-toast.tone-success {
  border-color: var(--cv-success);
  background: var(--cv-success-soft);
}

.cv-toast.tone-warning {
  border-color: var(--cv-warning);
  background: var(--cv-warning-soft);
}

.cv-toast.tone-error {
  border-color: var(--loft-destructive, #ef4444);
  background: var(--cv-danger-soft);
}

.cv-toast-close {
  appearance: none;
  background: transparent;
  border: none;
  color: var(--loft-muted-foreground);
  cursor: pointer;
  padding: 0 2px;
  font-size: 13px;
  line-height: 1;
  flex-shrink: 0;
}

/* Cards & Surfaces */
.cv-card {
  background: var(--loft-card, #181b22);
  color: var(--loft-card-foreground, var(--loft-foreground));
  border: 1px solid var(--loft-border, rgba(148, 163, 184, 0.2));
  border-radius: var(--loft-radius, 8px);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  box-shadow: var(--cv-shadow-sm);
}

.cv-card-compact {
  padding: 8px 9px;
  gap: 6px;
}

.cv-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.cv-section-title {
  font-size: 11px;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--loft-muted-foreground);
}

/* Buttons */
.cv-btn {
  appearance: none;
  border: 1px solid var(--loft-border, rgba(148, 163, 184, 0.25));
  background: var(--loft-secondary, rgba(148, 163, 184, 0.12));
  color: var(--loft-secondary-foreground, var(--loft-foreground));
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  padding: 5px 8px;
  font-size: 11.5px;
  font-weight: 550;
  line-height: 1.2;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  white-space: nowrap;
  max-width: 100%;
  transition: background 120ms ease, border-color 120ms ease, opacity 120ms ease;
}

.cv-btn:hover:not(:disabled) {
  background: var(--loft-accent, rgba(148, 163, 184, 0.2));
  color: var(--loft-accent-foreground, var(--loft-foreground));
}

.cv-btn:focus-visible,
.cv-input:focus-visible,
.cv-select:focus-visible,
.cv-textarea:focus-visible,
.cv-tab-btn:focus-visible {
  outline: 2px solid var(--loft-ring, var(--loft-primary));
  outline-offset: 1px;
}

.cv-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.cv-btn-primary {
  background: var(--loft-primary, #38bdf8);
  color: var(--loft-primary-foreground, #090d16);
  border-color: transparent;
}

.cv-btn-primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--loft-primary, #38bdf8);
  color: var(--loft-primary-foreground, #090d16);
}

.cv-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--loft-muted-foreground);
  padding: 4px 6px;
}

.cv-btn-ghost:hover:not(:disabled) {
  background: var(--loft-accent);
  color: var(--loft-foreground);
}

.cv-btn-danger {
  background: var(--cv-danger-soft);
  border-color: var(--loft-destructive, #ef4444);
  color: var(--loft-foreground);
}

.cv-btn-xs {
  padding: 3px 7px;
  font-size: 11px;
}

.cv-btn-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

/* Inputs & Inline Forms */
.cv-form {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px;
  border-radius: calc(var(--loft-radius, 8px) - 1px);
  background: var(--loft-muted, rgba(148, 163, 184, 0.08));
  border: 1px solid var(--loft-border);
}

.cv-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.cv-label {
  font-size: 11px;
  font-weight: 550;
  color: var(--loft-muted-foreground);
}

.cv-input,
.cv-select,
.cv-textarea {
  width: 100%;
  min-width: 0;
  background: var(--loft-background);
  color: var(--loft-foreground);
  border: 1px solid var(--loft-input, var(--loft-border));
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  padding: 5px 7px;
  font-family: inherit;
  font-size: 11.5px;
  line-height: 1.4;
}

.cv-textarea {
  resize: vertical;
  min-height: 58px;
}

.cv-textarea-mono {
  font-family: var(--loft-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10.5px;
  min-height: 92px;
}

.cv-checkbox-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--loft-foreground);
  cursor: pointer;
}

.cv-form-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

/* Switcher & Sandbox Hero */
.cv-switcher-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cv-switcher-select {
  flex: 1;
  min-width: 0;
}

.cv-vein-title {
  font-size: 13.5px;
  font-weight: 650;
  line-height: 1.3;
  color: var(--loft-foreground);
  overflow-wrap: anywhere;
}

.cv-vein-goal {
  font-size: 11.5px;
  color: var(--loft-muted-foreground);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.cv-kpi-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.cv-kpi-box {
  background: var(--loft-muted, rgba(148, 163, 184, 0.08));
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  padding: 6px 7px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.cv-kpi-val {
  font-size: 14px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.cv-kpi-label {
  font-size: 10px;
  color: var(--loft-muted-foreground);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Badges & Chips */
.cv-chip-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.cv-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1.5px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 550;
  background: var(--loft-muted);
  color: var(--loft-muted-foreground);
  border: 1px solid var(--loft-border);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cv-chip-mono {
  font-family: var(--loft-font-mono, ui-monospace, monospace);
  font-size: 10px;
}

.cv-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1.5px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  border: 1px solid transparent;
  white-space: nowrap;
  flex-shrink: 0;
}

.cv-status-draft {
  background: var(--loft-muted);
  color: var(--loft-muted-foreground);
  border-color: var(--loft-border);
}

.cv-status-discussing {
  background: var(--cv-lane-indigo-soft);
  color: var(--cv-lane-indigo);
  border-color: var(--cv-lane-indigo);
}

.cv-status-locked {
  background: var(--cv-warning-soft);
  color: var(--cv-warning);
  border-color: var(--cv-warning);
}

.cv-status-merged {
  background: var(--cv-success-soft);
  color: var(--cv-success);
  border-color: var(--cv-success);
}

.cv-status-abandoned {
  background: var(--loft-muted);
  color: var(--loft-muted-foreground);
  border-color: var(--loft-border);
  text-decoration: line-through;
}

/* Lane Color Swatches & Dots */
.cv-lane-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  display: inline-block;
  flex-shrink: 0;
}

.cv-lane-teal { background: var(--cv-lane-teal); }
.cv-lane-indigo { background: var(--cv-lane-indigo); }
.cv-lane-emerald { background: var(--cv-lane-emerald); }
.cv-lane-violet { background: var(--cv-lane-violet); }
.cv-lane-amber { background: var(--cv-lane-amber); }
.cv-lane-rose { background: var(--cv-lane-rose); }

.cv-swatch-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.cv-swatch-btn {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  border: 2px solid transparent;
  cursor: pointer;
  padding: 0;
}

.cv-swatch-btn.is-selected {
  border-color: var(--loft-foreground);
  box-shadow: 0 0 0 2px var(--loft-background) inset;
}

/* Mini-Graph SVG Styling */
.cv-minigraph-frame {
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  padding: 4px;
  overflow: hidden;
  width: 100%;
}

.cv-minigraph-svg {
  display: block;
  width: 100%;
  max-width: 100%;
  height: auto;
}

.cv-mg-spine-backdrop {
  stroke: var(--loft-border);
  stroke-width: 6;
  stroke-linecap: round;
  opacity: 0.22;
}

.cv-mg-spine {
  stroke: var(--loft-primary, #38bdf8);
  stroke-width: 2.25;
  stroke-linecap: round;
}

.cv-mg-edge {
  stroke-width: 1.8;
  stroke-linecap: round;
  opacity: 0.88;
}

.cv-mg-edge-merge {
  stroke-width: 2;
}

.cv-mg-row-hit {
  fill: transparent;
  transition: fill 120ms ease;
}

.cv-mg-node {
  cursor: pointer;
}

.cv-mg-node:hover .cv-mg-row-hit {
  fill: var(--loft-accent, rgba(148, 163, 184, 0.14));
}

.cv-mg-row-hit.is-selected {
  fill: var(--loft-accent, rgba(148, 163, 184, 0.2));
}

.cv-mg-select-ring {
  fill: none;
  stroke: var(--loft-primary, #38bdf8);
  stroke-width: 1.5;
  stroke-dasharray: 2.5 2;
}

.cv-mg-pulse-ring {
  stroke-width: 1.2;
  opacity: 0.7;
}

.cv-mg-goal-outer {
  fill: var(--loft-card);
  stroke: var(--loft-primary, #38bdf8);
  stroke-width: 2.2;
}

.cv-mg-goal-inner {
  fill: var(--loft-primary, #38bdf8);
}

.cv-mg-milestone-dot {
  fill: var(--loft-primary, #38bdf8);
  stroke: var(--loft-card);
  stroke-width: 1.8;
}

.cv-mg-merge-diamond {
  fill: var(--cv-success);
  stroke: var(--loft-card);
  stroke-width: 1.5;
}

.cv-mg-merge-glyph {
  fill: var(--loft-background);
  font-size: 8.5px;
  font-weight: 700;
  pointer-events: none;
}

.cv-mg-note-box {
  fill: var(--loft-muted-foreground);
  stroke: var(--loft-card);
  stroke-width: 1.5;
}

.cv-mg-label {
  font-size: 11px;
  fill: var(--loft-foreground);
  pointer-events: none;
}

.cv-mg-label-main {
  font-weight: 600;
}

.cv-mg-label-main.is-merge {
  fill: var(--cv-success);
}

.cv-mg-label-branch {
  font-weight: 500;
}

.cv-mg-badge-text {
  font-size: 9.5px;
  font-weight: 600;
  fill: var(--loft-muted-foreground);
  pointer-events: none;
}

.cv-mg-badge-locked {
  fill: var(--cv-warning);
}

.cv-mg-badge-merged {
  fill: var(--cv-success);
}

.cv-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 10px;
  color: var(--loft-muted-foreground);
}

/* Filter Bar (Forks Tab) */
.cv-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.cv-filter-pill {
  appearance: none;
  border: 1px solid var(--loft-border);
  background: var(--loft-card);
  color: var(--loft-muted-foreground);
  border-radius: 999px;
  padding: 3.5px 8px;
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-variant-numeric: tabular-nums;
}

.cv-filter-pill:hover {
  background: var(--loft-accent);
  color: var(--loft-foreground);
}

.cv-filter-pill.is-active {
  background: var(--loft-primary);
  color: var(--loft-primary-foreground);
  border-color: transparent;
}

/* Fork Cards */
.cv-fork-card {
  border-left: 3px solid var(--loft-border);
}

.cv-fork-card.is-focused {
  border-color: var(--loft-primary, #38bdf8);
  box-shadow: 0 0 0 1px var(--loft-primary, #38bdf8);
}

.cv-fork-card[data-lane="teal"] { border-left-color: var(--cv-lane-teal); }
.cv-fork-card[data-lane="indigo"] { border-left-color: var(--cv-lane-indigo); }
.cv-fork-card[data-lane="emerald"] { border-left-color: var(--cv-lane-emerald); }
.cv-fork-card[data-lane="violet"] { border-left-color: var(--cv-lane-violet); }
.cv-fork-card[data-lane="amber"] { border-left-color: var(--cv-lane-amber); }
.cv-fork-card[data-lane="rose"] { border-left-color: var(--cv-lane-rose); }

.cv-fork-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.cv-fork-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cv-fork-title {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--loft-foreground);
  overflow-wrap: anywhere;
}

.cv-fork-question {
  font-size: 11.5px;
  color: var(--loft-muted-foreground);
  overflow-wrap: anywhere;
  line-height: 1.45;
}

.cv-code-box {
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 2px);
  padding: 7px 8px;
  font-family: var(--loft-font-mono, ui-monospace, monospace);
  font-size: 10.5px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 180px;
  overflow-y: auto;
  color: var(--loft-foreground);
}

.cv-reply-box {
  background: var(--loft-muted, rgba(148, 163, 184, 0.08));
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 2px);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cv-reply-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
  color: var(--loft-muted-foreground);
}

.cv-reply-content {
  font-size: 11.5px;
  color: var(--loft-foreground);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.cv-seal-box {
  background: var(--cv-warning-soft);
  border: 1px solid var(--cv-warning);
  border-radius: calc(var(--loft-radius, 6px) - 2px);
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.cv-seal-box.is-merged {
  background: var(--cv-success-soft);
  border-color: var(--cv-success);
}

.cv-seal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  font-weight: 650;
}

.cv-seal-list {
  margin: 0;
  padding-left: 16px;
  font-size: 11px;
  color: var(--loft-foreground);
  overflow-wrap: anywhere;
}

/* Archive Vault Stats & Read-Only Viewer */
.cv-stats-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.cv-stat-tile {
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.cv-stat-num {
  font-size: 15px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--loft-foreground);
  line-height: 1.15;
}

.cv-stat-num.is-accent {
  color: var(--cv-success);
}

.cv-stat-sub {
  font-size: 10px;
  color: var(--loft-muted-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cv-timeline {
  display: flex;
  flex-direction: column;
  gap: 7px;
  border-left: 2px solid var(--loft-border);
  padding-left: 10px;
  margin-left: 4px;
}

.cv-timeline-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.cv-empty {
  text-align: center;
  padding: 20px 12px;
  color: var(--loft-muted-foreground);
  border: 1px dashed var(--loft-border);
  border-radius: var(--loft-radius, 8px);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.cv-empty-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--loft-foreground);
}

.cv-empty-desc {
  font-size: 11px;
  max-width: 260px;
  line-height: 1.45;
}

.cv-loading {
  padding: 24px 12px;
  text-align: center;
  color: var(--loft-muted-foreground);
  font-size: 12px;
}

.cv-divider {
  height: 1px;
  background: var(--loft-border);
  margin: 2px 0;
}

/* Branch Detail Drill-Down View (具体干了什么 + 关联产出 + 完整对话) */
.cv-detail-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.cv-detail-hero {
  border-left: 3px solid var(--loft-primary, #38bdf8);
}

.cv-detail-hero[data-lane="teal"] { border-left-color: var(--cv-lane-teal); }
.cv-detail-hero[data-lane="indigo"] { border-left-color: var(--cv-lane-indigo); }
.cv-detail-hero[data-lane="emerald"] { border-left-color: var(--cv-lane-emerald); }
.cv-detail-hero[data-lane="violet"] { border-left-color: var(--cv-lane-violet); }
.cv-detail-hero[data-lane="amber"] { border-left-color: var(--cv-lane-amber); }
.cv-detail-hero[data-lane="rose"] { border-left-color: var(--cv-lane-rose); }

.cv-activity-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 7px;
  border-radius: calc(var(--loft-radius, 6px) - 2px);
  background: var(--loft-muted, rgba(148, 163, 184, 0.08));
  border: 1px solid var(--loft-border);
  font-family: var(--loft-font-mono, ui-monospace, monospace);
  font-size: 10.5px;
  color: var(--loft-muted-foreground);
}

.cv-work-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cv-work-item {
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.cv-work-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  flex-wrap: wrap;
}

.cv-work-status-btn {
  appearance: none;
  border: 1px solid var(--loft-border);
  border-radius: 999px;
  padding: 1.5px 7px;
  font-size: 10px;
  font-weight: 650;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.cv-work-status-btn:disabled {
  cursor: default;
  opacity: 0.8;
}

.cv-work-status-done {
  background: var(--cv-success-soft);
  color: var(--cv-success);
  border-color: var(--cv-success);
}

.cv-work-status-in_progress {
  background: var(--cv-warning-soft);
  color: var(--cv-warning);
  border-color: var(--cv-warning);
}

.cv-work-status-blocked {
  background: var(--cv-danger-soft);
  color: var(--loft-destructive, #ef4444);
  border-color: var(--loft-destructive, #ef4444);
}

.cv-work-title {
  font-size: 11.5px;
  font-weight: 650;
  color: var(--loft-foreground);
  overflow-wrap: anywhere;
}

.cv-work-detail {
  font-size: 11px;
  color: var(--loft-muted-foreground);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.cv-evidence-chip {
  display: inline-flex;
  align-items: center;
  padding: 1.5px 6px;
  border-radius: 4px;
  background: var(--loft-muted);
  border: 1px solid var(--loft-border);
  font-family: var(--loft-font-mono, ui-monospace, monospace);
  font-size: 10px;
  color: var(--cv-lane-teal);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cv-artifact-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.cv-artifact-item {
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.cv-artifact-ref {
  font-family: var(--loft-font-mono, ui-monospace, monospace);
  font-size: 10px;
  color: var(--loft-muted-foreground);
  overflow-wrap: anywhere;
}

.cv-thread-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.cv-chat-bubble {
  border-radius: calc(var(--loft-radius, 6px));
  border: 1px solid var(--loft-border);
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.cv-chat-bubble.role-owner {
  background: var(--cv-lane-teal-soft);
  border-color: var(--cv-lane-teal);
  margin-left: 12px;
}

.cv-chat-bubble.role-bot {
  background: var(--loft-background);
  border-color: var(--loft-border);
  margin-right: 8px;
}

.cv-chat-bubble.role-system {
  background: var(--loft-muted);
  border-style: dashed;
}

.cv-inline-code {
  font-family: var(--loft-font-mono, ui-monospace, monospace);
  font-size: 10.5px;
  padding: 0.5px 3.5px;
  border-radius: 3px;
  background: var(--loft-muted);
  border: 1px solid var(--loft-border);
}

.cv-title-link {
  appearance: none;
  background: transparent;
  border: none;
  padding: 0;
  text-align: left;
  cursor: pointer;
  color: inherit;
  font: inherit;
}

.cv-title-link:hover {
  text-decoration: underline;
}

/* v0.3.0 — 0-Token Gate, 3-Strike Circuit Breaker & Cold-Start Blind Audit (320px zero-overflow) */
.cv-mg-gate-dot {
  stroke: var(--loft-card, #181b22);
  stroke-width: 1.2;
}

.cv-mg-gate-dot-pass {
  fill: var(--cv-success);
}

.cv-mg-gate-dot-fail {
  fill: var(--cv-warning);
}

.cv-mg-gate-dot-blocked {
  fill: var(--loft-destructive, #ef4444);
}

.cv-mg-badge-pass {
  fill: var(--cv-success);
}

.cv-mg-badge-fail {
  fill: var(--cv-warning);
}

.cv-mg-badge-blocked {
  fill: var(--loft-destructive, #ef4444);
}

.cv-gate-health-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  padding: 6px 8px;
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  min-width: 0;
}

.cv-gate-health-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.cv-gate-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  padding: 5px 7px;
  border-radius: calc(var(--loft-radius, 6px) - 2px);
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  min-width: 0;
}

.cv-gate-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.cv-gate-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1.5px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 650;
  border: 1px solid transparent;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-gate-badge-idle {
  background: var(--loft-muted);
  color: var(--loft-muted-foreground);
  border-color: var(--loft-border);
}

.cv-gate-badge-pass {
  background: var(--cv-success-soft);
  color: var(--cv-success);
  border-color: var(--cv-success);
}

.cv-gate-badge-fail {
  background: var(--cv-warning-soft);
  color: var(--cv-warning);
  border-color: var(--cv-warning);
}

.cv-gate-badge-blocked {
  background: var(--cv-danger-soft);
  color: var(--loft-destructive, #ef4444);
  border-color: var(--loft-destructive, #ef4444);
}

.cv-track-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1.5px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  border: 1px solid transparent;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-track-oracle_direct {
  background: var(--cv-lane-teal-soft);
  color: var(--cv-lane-teal);
  border-color: var(--cv-lane-teal);
}

.cv-track-cold_start_blind {
  background: var(--cv-lane-violet-soft);
  color: var(--cv-lane-violet);
  border-color: var(--cv-lane-violet);
}

.cv-halt-banner {
  background: var(--cv-danger-soft);
  border: 1px solid var(--loft-destructive, #ef4444);
  border-radius: calc(var(--loft-radius, 6px) - 2px);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--loft-foreground);
  overflow-wrap: anywhere;
  word-break: break-word;
  min-width: 0;
}

.cv-halt-title {
  font-weight: 650;
  color: var(--loft-destructive, #ef4444);
}

.cv-strike-ladder {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
  min-width: 0;
}

.cv-strike-step {
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 2px);
  padding: 5px 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  text-align: center;
}

.cv-strike-step.is-reached {
  background: var(--cv-warning-soft);
  border-color: var(--cv-warning);
}

.cv-strike-step.is-halted {
  background: var(--cv-danger-soft);
  border-color: var(--loft-destructive, #ef4444);
}

.cv-strike-step-num {
  font-size: 10.5px;
  font-weight: 700;
  color: var(--loft-foreground);
}

.cv-strike-step-desc {
  font-size: 9.5px;
  color: var(--loft-muted-foreground);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-check-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.cv-check-row {
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 2px);
  padding: 5px 7px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.cv-check-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
}

.cv-check-summary {
  font-size: 10.5px;
  color: var(--loft-muted-foreground);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-violation-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.cv-violation-card {
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  border-left: 3px solid var(--cv-warning);
  border-radius: calc(var(--loft-radius, 6px) - 2px);
  padding: 6px 7px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-violation-card.is-error {
  border-left-color: var(--loft-destructive, #ef4444);
}

.cv-violation-loc {
  font-family: var(--loft-font-mono, ui-monospace, monospace);
  font-size: 10px;
  font-weight: 600;
  color: var(--loft-foreground);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-violation-msg {
  font-size: 11px;
  color: var(--loft-foreground);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-violation-hint {
  font-size: 10.5px;
  color: var(--cv-lane-teal);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-audit-section {
  background: var(--loft-muted, rgba(148, 163, 184, 0.08));
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}

.cv-anti-self-note {
  font-size: 10.5px;
  color: var(--loft-muted-foreground);
  overflow-wrap: anywhere;
  word-break: break-word;
}

/* v0.4.0 Live Mission Sync Section (320-420px zero-overflow layout) */
.cv-live-section {
  border-color: var(--cv-lane-teal);
}

.cv-live-head-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.cv-live-head-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.cv-live-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.cv-live-item {
  background: var(--loft-background);
  border: 1px solid var(--loft-border);
  border-radius: calc(var(--loft-radius, 6px) - 1px);
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.cv-live-item.is-selected {
  border-color: var(--cv-lane-teal);
  background: var(--cv-lane-teal-soft);
}

.cv-live-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.cv-live-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 650;
  white-space: nowrap;
}

.cv-live-pill-active {
  background: var(--cv-lane-teal-soft);
  color: var(--cv-lane-teal);
}

.cv-live-pill-warning {
  background: var(--cv-warning-soft);
  color: var(--cv-warning);
}

.cv-live-pill-muted {
  background: var(--loft-muted, rgba(148, 163, 184, 0.16));
  color: var(--loft-muted-foreground);
}

.cv-live-workers-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: var(--cv-success-soft);
  color: var(--cv-success);
  white-space: nowrap;
}

.cv-live-item-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--loft-foreground);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-live-item-sub {
  font-size: 10.5px;
  color: var(--loft-muted-foreground);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-live-error-note {
  font-size: 10.5px;
  color: var(--cv-warning);
  background: var(--cv-warning-soft);
  border-radius: calc(var(--loft-radius, 6px) - 2px);
  padding: 5px 7px;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-live-truncated-note {
  font-size: 10px;
  color: var(--loft-muted-foreground);
  overflow-wrap: anywhere;
  word-break: break-word;
}
`
