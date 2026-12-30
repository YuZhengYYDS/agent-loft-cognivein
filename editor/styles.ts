/**
 * Studio Loft Architectural stylesheet for CogniVein (智脉) visual editor.
 * Adapts to Agent Loft `--loft-*` CSS theme tokens across Light and Dark modes.
 */

const STYLE_ELEMENT_ID = 'cognivein-editor-styles'

const EDITOR_CSS = `
:root,
.cv-root[data-theme="light"] {
  --cv-bg: var(--loft-background, #F6F5F0);
  --cv-surface: var(--loft-card, #FFFFFF);
  --cv-surface-elevated: var(--loft-popover, #FFFFFF);
  --cv-surface-subtle: var(--loft-muted, #EEEDE7);
  --cv-fg: var(--loft-foreground, #18181B);
  --cv-fg-muted: var(--loft-muted-foreground, #62646D);
  --cv-border: var(--loft-border, rgba(24, 24, 27, 0.12));
  --cv-border-strong: rgba(24, 24, 27, 0.22);
  --cv-input-border: var(--loft-input, rgba(24, 24, 27, 0.18));
  --cv-primary: var(--loft-primary, #111827);
  --cv-primary-fg: var(--loft-primary-foreground, #FAFAFA);
  --cv-accent: var(--loft-accent, #ECEBE4);
  --cv-accent-fg: var(--loft-accent-foreground, #18181B);
  --cv-danger: var(--loft-destructive, #DC2626);
  --cv-ring: var(--loft-ring, #0D9488);
  --cv-radius: var(--loft-radius, 10px);
  --cv-font-sans: var(--loft-font-sans, "PingFang SC", "Hiragino Sans GB", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  --cv-font-mono: var(--loft-font-mono, "SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace);

  --cv-grid-dot: rgba(24, 24, 27, 0.12);
  --cv-grid-major: rgba(24, 24, 27, 0.045);
  --cv-spine: #1E293B;
  --cv-spine-subtle: rgba(30, 41, 59, 0.16);
  --cv-card-shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 8px 24px rgba(15, 23, 42, 0.06);
  --cv-card-shadow-hover: 0 4px 12px rgba(15, 23, 42, 0.09), 0 14px 30px rgba(15, 23, 42, 0.09);
  --cv-drawer-shadow: -12px 0 36px rgba(15, 23, 42, 0.08);
  --cv-locked-bg: rgba(16, 185, 129, 0.13);
  --cv-locked-fg: #047857;
  --cv-locked-border: rgba(5, 150, 105, 0.36);
  --cv-discussing-bg: rgba(217, 119, 6, 0.14);
  --cv-discussing-fg: #B45309;
  --cv-merged-bg: rgba(13, 148, 136, 0.14);
  --cv-merged-fg: #0F766E;
  --cv-draft-bg: rgba(100, 116, 139, 0.13);
  --cv-draft-fg: #475569;
  --cv-offline-bg: rgba(217, 119, 6, 0.12);
  --cv-offline-fg: #B45309;
  --cv-online-bg: rgba(16, 185, 129, 0.13);
  --cv-online-fg: #047857;
  --cv-danger-bg: rgba(220, 38, 38, 0.11);
  --cv-danger-fg: #B91C1C;
  --cv-danger-border: rgba(220, 38, 38, 0.36);
  --cv-warn-bg: rgba(217, 119, 6, 0.13);
  --cv-warn-fg: #B45309;
  --cv-warn-border: rgba(217, 119, 6, 0.34);
  --cv-blind-bg: rgba(124, 58, 237, 0.11);
  --cv-blind-fg: #6D28D9;
  --cv-blind-border: rgba(124, 58, 237, 0.28);
  --cv-oracle-bg: rgba(2, 132, 199, 0.11);
  --cv-oracle-fg: #0369A1;
  --cv-oracle-border: rgba(2, 132, 199, 0.26);
}

.cv-root[data-theme="dark"] {
  --cv-bg: var(--loft-background, #111317);
  --cv-surface: var(--loft-card, #181B22);
  --cv-surface-elevated: var(--loft-popover, #1E222B);
  --cv-surface-subtle: var(--loft-muted, #222732);
  --cv-fg: var(--loft-foreground, #F3F4F6);
  --cv-fg-muted: var(--loft-muted-foreground, #9CA3AF);
  --cv-border: var(--loft-border, rgba(255, 255, 255, 0.10));
  --cv-border-strong: rgba(255, 255, 255, 0.19);
  --cv-input-border: var(--loft-input, rgba(255, 255, 255, 0.15));
  --cv-primary: var(--loft-primary, #F3F4F6);
  --cv-primary-fg: var(--loft-primary-foreground, #111317);
  --cv-accent: var(--loft-accent, #252A36);
  --cv-accent-fg: var(--loft-accent-foreground, #F3F4F6);
  --cv-danger: var(--loft-destructive, #F87171);
  --cv-ring: var(--loft-ring, #2DD4BF);

  --cv-grid-dot: rgba(255, 255, 255, 0.10);
  --cv-grid-major: rgba(255, 255, 255, 0.032);
  --cv-spine: #E2E8F0;
  --cv-spine-subtle: rgba(226, 232, 240, 0.16);
  --cv-card-shadow: 0 2px 6px rgba(0, 0, 0, 0.32), 0 12px 28px rgba(0, 0, 0, 0.28);
  --cv-card-shadow-hover: 0 6px 16px rgba(0, 0, 0, 0.42), 0 18px 36px rgba(0, 0, 0, 0.34);
  --cv-drawer-shadow: -16px 0 44px rgba(0, 0, 0, 0.44);
  --cv-locked-bg: rgba(52, 211, 153, 0.16);
  --cv-locked-fg: #6EE7B7;
  --cv-locked-border: rgba(52, 211, 153, 0.36);
  --cv-discussing-bg: rgba(251, 191, 36, 0.16);
  --cv-discussing-fg: #FCD34D;
  --cv-merged-bg: rgba(45, 212, 191, 0.16);
  --cv-merged-fg: #5EEAD4;
  --cv-draft-bg: rgba(148, 163, 184, 0.16);
  --cv-draft-fg: #CBD5E1;
  --cv-offline-bg: rgba(251, 191, 36, 0.15);
  --cv-offline-fg: #FCD34D;
  --cv-online-bg: rgba(52, 211, 153, 0.15);
  --cv-online-fg: #6EE7B7;
  --cv-danger-bg: rgba(239, 68, 68, 0.17);
  --cv-danger-fg: #FCA5A5;
  --cv-danger-border: rgba(248, 113, 113, 0.44);
  --cv-warn-bg: rgba(245, 158, 11, 0.17);
  --cv-warn-fg: #FCD34D;
  --cv-warn-border: rgba(251, 191, 36, 0.38);
  --cv-blind-bg: rgba(167, 139, 250, 0.17);
  --cv-blind-fg: #C4B5FD;
  --cv-blind-border: rgba(167, 139, 250, 0.34);
  --cv-oracle-bg: rgba(56, 189, 248, 0.15);
  --cv-oracle-fg: #7DD3FC;
  --cv-oracle-border: rgba(56, 189, 248, 0.32);
}

* {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--cv-bg);
  color: var(--cv-fg);
  font-family: var(--cv-font-sans);
  -webkit-font-smoothing: antialiased;
}

.cv-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100vh;
  background: var(--cv-bg);
  color: var(--cv-fg);
  font-family: var(--cv-font-sans);
  user-select: none;
  position: relative;
}

/* ---------- Top Studio Loft Command Bar ---------- */
.cv-topbar {
  height: 52px;
  flex: 0 0 52px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 16px;
  background: var(--cv-surface);
  border-bottom: 1px solid var(--cv-border);
  z-index: 20;
}

.cv-topbar-left,
.cv-topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.cv-brand-mark {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--cv-primary);
  color: var(--cv-primary-fg);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
}

.cv-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.cv-doc-title {
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--cv-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 340px;
  cursor: pointer;
  padding: 3px 6px;
  border-radius: 6px;
  transition: background 120ms ease;
}

.cv-doc-title:hover {
  background: var(--cv-accent);
}

.cv-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.cv-pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
}

.cv-pill--active {
  background: var(--cv-merged-bg);
  color: var(--cv-merged-fg);
}

.cv-pill--archived {
  background: var(--cv-draft-bg);
  color: var(--cv-draft-fg);
}

.cv-pill--online {
  background: var(--cv-online-bg);
  color: var(--cv-online-fg);
}

.cv-pill--offline {
  background: var(--cv-offline-bg);
  color: var(--cv-offline-fg);
}

.cv-pill--readonly {
  background: var(--cv-draft-bg);
  color: var(--cv-draft-fg);
}

.cv-divider {
  width: 1px;
  height: 20px;
  background: var(--cv-border);
  margin: 0 2px;
}

/* ---------- Buttons ---------- */
.cv-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid var(--cv-border);
  background: var(--cv-surface);
  color: var(--cv-fg);
  font-family: var(--cv-font-sans);
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, transform 80ms ease;
  white-space: nowrap;
}

.cv-btn:hover:not(:disabled) {
  background: var(--cv-accent);
  border-color: var(--cv-border-strong);
}

.cv-btn:active:not(:disabled) {
  transform: translateY(0.5px);
}

.cv-btn:disabled {
  opacity: 0.46;
  cursor: not-allowed;
}

.cv-btn--primary {
  background: var(--cv-primary);
  color: var(--cv-primary-fg);
  border-color: transparent;
}

.cv-btn--primary:hover:not(:disabled) {
  background: var(--cv-primary);
  opacity: 0.91;
}

.cv-btn--teal {
  background: #0D9488;
  color: #FFFFFF;
  border-color: transparent;
}

.cv-btn--teal:hover:not(:disabled) {
  background: #0F766E;
}

.cv-btn--warn {
  background: var(--cv-warn-bg);
  color: var(--cv-warn-fg);
  border-color: var(--cv-warn-border);
}

.cv-btn--warn:hover:not(:disabled) {
  filter: brightness(0.96);
}

.cv-btn--danger {
  background: #DC2626;
  color: #FFFFFF;
  border-color: transparent;
}

.cv-btn--danger:hover:not(:disabled) {
  background: #B91C1C;
}

.cv-btn--subtle {
  background: var(--cv-surface-subtle);
  border-color: transparent;
}

.cv-btn--icon {
  width: 30px;
  padding: 0;
}

.cv-btn--sm {
  height: 26px;
  padding: 0 9px;
  font-size: 11.5px;
}

.cv-zoom-group {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--cv-border);
  border-radius: 7px;
  overflow: hidden;
  background: var(--cv-surface-subtle);
}

.cv-zoom-group .cv-btn {
  border: none;
  border-radius: 0;
  height: 28px;
  background: transparent;
}

.cv-zoom-label {
  min-width: 44px;
  text-align: center;
  font-family: var(--cv-font-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--cv-fg-muted);
  cursor: pointer;
  padding: 0 4px;
}

/* ---------- Workspace Body (Canvas + Collapsible Drawer) ---------- */
.cv-workspace {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  position: relative;
  overflow: hidden;
}

.cv-stage {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  position: relative;
  overflow: hidden;
  cursor: grab;
  background-color: var(--cv-bg);
  background-image:
    radial-gradient(circle, var(--cv-grid-dot) 1.15px, transparent 1.15px),
    linear-gradient(to right, var(--cv-grid-major) 1px, transparent 1px),
    linear-gradient(to bottom, var(--cv-grid-major) 1px, transparent 1px);
  background-size: 24px 24px, 120px 120px, 120px 120px;
}

.cv-stage.is-panning {
  cursor: grabbing;
}

.cv-svg {
  width: 100%;
  height: 100%;
  display: block;
  overflow: visible;
}

/* ---------- SVG Interactive Node & Edge Styles ---------- */
.cv-node {
  cursor: pointer;
  transition: opacity 150ms ease;
}

.cv-node text,
.cv-node tspan {
  user-select: none;
}

.cv-node.is-dimmed {
  opacity: 0.58;
}

.cv-node-card {
  transition: filter 150ms ease, stroke 150ms ease, stroke-width 150ms ease;
}

.cv-node:hover .cv-node-card {
  filter: drop-shadow(0 6px 14px rgba(15, 23, 42, 0.16));
}

.cv-edge {
  fill: none;
  transition: opacity 160ms ease, stroke-width 160ms ease;
}

.cv-edge.is-dimmed {
  opacity: 0.34;
}

.cv-edge.is-highlighted {
  stroke-width: 3.1;
}

@keyframes cvPulseRing {
  0% {
    transform: scale(1);
    opacity: 0.72;
  }
  70% {
    transform: scale(2.15);
    opacity: 0;
  }
  100% {
    transform: scale(2.15);
    opacity: 0;
  }
}

.cv-pulse-ring {
  transform-box: fill-box;
  transform-origin: center;
  animation: cvPulseRing 2.1s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

/* ---------- Floating Legend & Stats Bar ---------- */
.cv-legend {
  position: absolute;
  left: 16px;
  bottom: 16px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 7px 13px;
  border-radius: 9px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  box-shadow: var(--cv-card-shadow);
  font-size: 11.5px;
  color: var(--cv-fg-muted);
  z-index: 10;
  pointer-events: auto;
}

.cv-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.cv-legend-swatch {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  display: inline-block;
}

.cv-legend-diamond {
  width: 9px;
  height: 9px;
  transform: rotate(45deg);
  border-radius: 2px;
  display: inline-block;
  border: 1.6px solid var(--cv-spine);
  background: var(--cv-surface);
}

.cv-legend-sep {
  width: 1px;
  height: 12px;
  background: var(--cv-border);
}

.cv-legend-mono {
  font-family: var(--cv-font-mono);
  font-size: 11px;
}

/* ---------- Empty State Overlay ---------- */
.cv-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.cv-empty-card {
  pointer-events: auto;
  width: 380px;
  padding: 24px;
  border-radius: 14px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  box-shadow: var(--cv-card-shadow);
  text-align: center;
}

.cv-empty-title {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 650;
}

.cv-empty-desc {
  margin: 0 0 16px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--cv-fg-muted);
}

/* ---------- Right Inspector & Action Drawer ---------- */
.cv-drawer {
  width: clamp(430px, 34vw, 480px);
  flex: 0 0 clamp(430px, 34vw, 480px);
  max-width: 92vw;
  height: 100%;
  background: var(--cv-surface);
  border-left: 1px solid var(--cv-border);
  box-shadow: var(--cv-drawer-shadow);
  display: flex;
  flex-direction: column;
  z-index: 15;
  user-select: text;
}

.cv-drawer.is-closed {
  display: none;
}

.cv-drawer-header {
  flex: 0 0 auto;
  padding: 10px 14px;
  border-bottom: 1px solid var(--cv-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cv-drawer-heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.cv-drawer-kicker {
  font-size: 10.5px;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--cv-fg-muted);
}

.cv-drawer-title {
  font-size: 14px;
  font-weight: 650;
  color: var(--cv-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cv-drawer-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cv-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 11px;
  border-radius: 10px;
  background: var(--cv-surface-subtle);
  border: 1px solid var(--cv-border);
}

.cv-section--card {
  background: var(--cv-surface);
}

.cv-section--seal {
  background: var(--cv-locked-bg);
  border-color: var(--cv-locked-border);
}

.cv-section-title {
  font-size: 12px;
  font-weight: 650;
  color: var(--cv-fg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cv-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.cv-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--cv-fg-muted);
}

.cv-input,
.cv-textarea,
.cv-select {
  width: 100%;
  border-radius: 7px;
  border: 1px solid var(--cv-input-border);
  background: var(--cv-surface);
  color: var(--cv-fg);
  font-family: var(--cv-font-sans);
  font-size: 12.5px;
  padding: 7px 10px;
  outline: none;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}

.cv-textarea {
  resize: vertical;
  min-height: 72px;
  line-height: 1.5;
}

.cv-input:focus,
.cv-textarea:focus,
.cv-select:focus {
  border-color: var(--cv-ring);
  box-shadow: 0 0 0 2px rgba(13, 148, 136, 0.18);
}

.cv-code-preview {
  margin: 0;
  padding: 10px 11px;
  border-radius: 8px;
  background: var(--cv-bg);
  border: 1px solid var(--cv-border);
  font-family: var(--cv-font-mono);
  font-size: 11px;
  line-height: 1.55;
  color: var(--cv-fg);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 210px;
  overflow-y: auto;
}

.cv-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cv-row--between {
  justify-content: space-between;
}

.cv-color-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 6px;
}

.cv-color-chip {
  height: 28px;
  border-radius: 7px;
  border: 2px solid transparent;
  background: var(--cv-surface);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--cv-fg);
}

.cv-color-chip.is-selected {
  border-color: var(--cv-fg);
}

.cv-stepper {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
}

.cv-step {
  padding: 5px 4px;
  border-radius: 6px;
  text-align: center;
  font-size: 10.5px;
  font-weight: 600;
  background: var(--cv-surface-subtle);
  color: var(--cv-fg-muted);
  border: 1px solid var(--cv-border);
}

.cv-step.is-active {
  background: var(--cv-primary);
  color: var(--cv-primary-fg);
  border-color: transparent;
}

.cv-step.is-done {
  background: var(--cv-merged-bg);
  color: var(--cv-merged-fg);
  border-color: transparent;
}

.cv-reply-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cv-reply-item {
  padding: 9px 10px;
  border-radius: 8px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cv-reply-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--cv-fg-muted);
}

.cv-reply-author {
  font-weight: 650;
  color: var(--cv-fg);
}

.cv-reply-body {
  font-size: 12px;
  line-height: 1.5;
  color: var(--cv-fg);
  white-space: pre-wrap;
  word-break: break-word;
}

.cv-link-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--cv-border);
  background: var(--cv-surface);
  cursor: pointer;
  text-align: left;
  width: 100%;
  color: var(--cv-fg);
  font-family: var(--cv-font-sans);
}

.cv-link-item:hover {
  background: var(--cv-accent);
}

.cv-stats-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}

.cv-stat-box {
  padding: 10px;
  border-radius: 8px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
}

.cv-stat-value {
  font-family: var(--cv-font-mono);
  font-size: 18px;
  font-weight: 700;
  color: var(--cv-fg);
}

.cv-stat-label {
  font-size: 11px;
  color: var(--cv-fg-muted);
  margin-top: 2px;
}

.cv-seal-hash {
  font-family: var(--cv-font-mono);
  font-size: 11px;
  font-weight: 650;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--cv-surface);
  color: var(--cv-locked-fg);
  border: 1px solid var(--cv-locked-border);
}

.cv-checkbox-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--cv-fg);
  cursor: pointer;
}

.cv-helper {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--cv-fg-muted);
}

/* ---------- Toast Notification ---------- */
.cv-toast {
  position: absolute;
  left: 50%;
  top: 64px;
  transform: translateX(-50%) translateY(-10px);
  padding: 8px 15px;
  border-radius: 999px;
  background: var(--cv-primary);
  color: var(--cv-primary-fg);
  font-size: 12px;
  font-weight: 600;
  box-shadow: var(--cv-card-shadow-hover);
  opacity: 0;
  pointer-events: none;
  transition: opacity 180ms ease, transform 180ms ease;
  z-index: 40;
  max-width: 520px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cv-toast.is-visible {
  opacity: 1;
  transform: translateX(-50%) translateY(0);
}

.cv-warning-banner {
  padding: 7px 14px;
  background: var(--cv-offline-bg);
  color: var(--cv-offline-fg);
  border-bottom: 1px solid var(--cv-border);
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

/* ---------- Branch Inspector 4-Tab Segmented Bar ---------- */
.cv-drawer-tabs {
  position: sticky;
  top: -12px;
  z-index: 6;
  margin: -12px -14px 0;
  padding: 8px 14px;
  background: var(--cv-surface);
  border-bottom: 1px solid var(--cv-border);
}

.cv-segmented {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  background: var(--cv-surface-subtle);
  border: 1px solid var(--cv-border);
}

.cv-seg-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--cv-fg-muted);
  border-radius: 6px;
  padding: 6px 4px;
  min-width: 0;
  font-family: var(--cv-font-sans);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.cv-seg-btn:hover {
  color: var(--cv-fg);
}

.cv-seg-btn.is-active {
  background: var(--cv-surface);
  color: var(--cv-fg);
  border-color: var(--cv-border);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.cv-seg-badge {
  font-family: var(--cv-font-mono);
  font-size: 9.5px;
  font-weight: 700;
  padding: 0 4px;
  height: 15px;
  line-height: 15px;
  border-radius: 999px;
  background: var(--cv-surface-subtle);
  color: var(--cv-fg-muted);
  flex: 0 0 auto;
}

.cv-seg-btn.is-active .cv-seg-badge {
  background: var(--cv-merged-bg);
  color: var(--cv-merged-fg);
}

.cv-seg-badge--pass,
.cv-seg-btn.is-active .cv-seg-badge--pass {
  background: var(--cv-locked-bg);
  color: var(--cv-locked-fg);
}

.cv-seg-badge--warn,
.cv-seg-btn.is-active .cv-seg-badge--warn {
  background: var(--cv-warn-bg);
  color: var(--cv-warn-fg);
}

.cv-seg-badge--danger,
.cv-seg-btn.is-active .cv-seg-badge--danger {
  background: var(--cv-danger-bg);
  color: var(--cv-danger-fg);
}

.cv-seg-badge--neutral,
.cv-seg-btn.is-active .cv-seg-badge--neutral {
  background: var(--cv-draft-bg);
  color: var(--cv-draft-fg);
}

/* ---------- Branch Concrete Summary Strip ---------- */
.cv-summary-strip {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--cv-surface-subtle);
  border: 1px solid var(--cv-border);
}

.cv-summary-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.cv-metric-card {
  padding: 5px 8px;
  border-radius: 7px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.cv-metric-value {
  font-family: var(--cv-font-mono);
  font-size: 12.5px;
  font-weight: 700;
  color: var(--cv-fg);
}

.cv-metric-label {
  font-size: 10px;
  color: var(--cv-fg-muted);
}

.cv-question-callout {
  font-size: 11.5px;
  line-height: 1.42;
  color: var(--cv-fg);
  padding: 6px 9px;
  border-radius: 7px;
  background: var(--cv-surface);
  border-left: 3px solid var(--cv-ring);
}

/* ---------- Quick-Jump Pill Bar ---------- */
.cv-quick-jump {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.cv-jump-pill {
  appearance: none;
  flex: 1 1 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--cv-border);
  background: var(--cv-surface);
  color: var(--cv-fg);
  font-family: var(--cv-font-sans);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
  white-space: nowrap;
}

.cv-jump-pill:hover {
  background: var(--cv-accent);
  border-color: var(--cv-ring);
}

.cv-jump-count {
  font-family: var(--cv-font-mono);
  font-size: 10px;
  font-weight: 700;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--cv-merged-bg);
  color: var(--cv-merged-fg);
}

/* ---------- Section A: Work Log Execution Checklist ---------- */
.cv-work-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cv-work-card {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition: border-color 120ms ease;
}

.cv-work-card.is-blocked {
  border-color: rgba(220, 38, 38, 0.42);
}

.cv-work-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.cv-work-badges {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.cv-work-status-btn {
  appearance: none;
  border: 1px solid transparent;
  border-radius: 999px;
  padding: 2px 8px;
  font-family: var(--cv-font-sans);
  font-size: 10.5px;
  font-weight: 650;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition: opacity 120ms ease, transform 80ms ease;
}

.cv-work-status-btn:hover:not(:disabled) {
  opacity: 0.86;
}

.cv-work-status-btn:disabled {
  cursor: default;
}

.cv-work-status--done {
  background: var(--cv-locked-bg);
  color: var(--cv-locked-fg);
  border-color: var(--cv-locked-border);
}

.cv-work-status--in_progress {
  background: var(--cv-discussing-bg);
  color: var(--cv-discussing-fg);
}

.cv-work-status--blocked {
  background: rgba(220, 38, 38, 0.14);
  color: var(--cv-danger);
}

.cv-work-kind {
  font-size: 10.5px;
  font-weight: 650;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--cv-surface-subtle);
  color: var(--cv-fg-muted);
  border: 1px solid var(--cv-border);
}

.cv-work-title {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--cv-fg);
  line-height: 1.4;
}

.cv-work-detail {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--cv-fg-muted);
  white-space: pre-wrap;
  word-break: break-word;
}

.cv-work-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.cv-evidence-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--cv-bg);
  border: 1px solid var(--cv-border);
  font-family: var(--cv-font-mono);
  font-size: 10.5px;
  color: var(--cv-merged-fg);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cv-work-meta {
  font-size: 10.5px;
  color: var(--cv-fg-muted);
  font-family: var(--cv-font-mono);
}

/* ---------- Section B: Artifacts & Evidence ---------- */
.cv-artifact-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.cv-artifact-card {
  padding: 9px 10px;
  border-radius: 8px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.cv-artifact-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 auto;
}

.cv-artifact-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cv-artifact-kind {
  flex: 0 0 auto;
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--cv-merged-bg);
  color: var(--cv-merged-fg);
}

.cv-artifact-label {
  font-size: 12px;
  font-weight: 650;
  color: var(--cv-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cv-artifact-ref {
  font-family: var(--cv-font-mono);
  font-size: 11px;
  color: var(--cv-fg-muted);
  word-break: break-all;
}

.cv-artifact-note {
  font-size: 11px;
  color: var(--cv-fg-muted);
  line-height: 1.4;
}

/* ---------- Section C: Full Multi-Turn Conversation Thread ---------- */
.cv-thread {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cv-bubble {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--cv-border);
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-width: 95%;
}

.cv-bubble--owner {
  align-self: flex-end;
  background: var(--cv-merged-bg);
  border-color: rgba(13, 148, 136, 0.28);
}

.cv-bubble--bot {
  align-self: flex-start;
  background: var(--cv-surface);
  border-color: var(--cv-border);
}

.cv-bubble--system {
  align-self: center;
  max-width: 100%;
  background: var(--cv-bg);
  border-style: dashed;
}

.cv-bubble-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--cv-fg-muted);
}

.cv-bubble-author {
  font-weight: 700;
  color: var(--cv-fg);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.cv-role-tag {
  font-size: 9.5px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--cv-surface-subtle);
  color: var(--cv-fg-muted);
}

.cv-bubble-body {
  font-size: 12px;
  line-height: 1.58;
  color: var(--cv-fg);
  white-space: pre-wrap;
  word-break: break-word;
}

.cv-inline-code {
  font-family: var(--cv-font-mono);
  font-size: 11px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--cv-surface-subtle);
  border: 1px solid var(--cv-border);
}

.cv-composer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--cv-border);
}

.cv-inline-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 8px;
  background: var(--cv-surface);
  border: 1px dashed var(--cv-border-strong);
}

.cv-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.cv-source-cta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--cv-locked-border);
  background: var(--cv-surface);
  cursor: pointer;
  width: 100%;
  text-align: left;
  color: var(--cv-fg);
  font-family: var(--cv-font-sans);
  transition: background 120ms ease, border-color 120ms ease;
}

.cv-source-cta:hover {
  background: var(--cv-accent);
  border-color: var(--cv-ring);
}

/* ---------- Sandbox Gate Overview Chips (Canvas Legend) ---------- */
.cv-legend {
  max-width: calc(100% - 32px);
}

.cv-legend-gate {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.cv-legend-gate-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 999px;
  font-family: var(--cv-font-mono);
  font-size: 10.5px;
  font-weight: 700;
}

.cv-legend-gate-chip--pass {
  background: var(--cv-locked-bg);
  color: var(--cv-locked-fg);
}

.cv-legend-gate-chip--fail {
  background: var(--cv-warn-bg);
  color: var(--cv-warn-fg);
}

.cv-legend-gate-chip--blocked {
  background: var(--cv-danger-bg);
  color: var(--cv-danger-fg);
}

/* ---------- v0.3.0 Gate Inspector Tab Styles ---------- */
.cv-gate-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  font-family: var(--cv-font-mono);
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
}

.cv-gate-status-pill--pass {
  background: var(--cv-locked-bg);
  color: var(--cv-locked-fg);
  border: 1px solid var(--cv-locked-border);
}

.cv-gate-status-pill--fail {
  background: var(--cv-warn-bg);
  color: var(--cv-warn-fg);
  border: 1px solid var(--cv-warn-border);
}

.cv-gate-status-pill--blocked {
  background: var(--cv-danger-bg);
  color: var(--cv-danger-fg);
  border: 1px solid var(--cv-danger-border);
}

.cv-gate-status-pill--idle,
.cv-gate-status-pill--skip {
  background: var(--cv-draft-bg);
  color: var(--cv-draft-fg);
  border: 1px solid var(--cv-border);
}

.cv-track-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 650;
  white-space: nowrap;
}

.cv-track-pill--oracle {
  background: var(--cv-oracle-bg);
  color: var(--cv-oracle-fg);
  border: 1px solid var(--cv-oracle-border);
}

.cv-track-pill--blind {
  background: var(--cv-blind-bg);
  color: var(--cv-blind-fg);
  border: 1px solid var(--cv-blind-border);
}

.cv-track-pill--verified {
  background: var(--cv-merged-bg);
  color: var(--cv-merged-fg);
  border: 1px solid var(--cv-locked-border);
}

.cv-gate-meta-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.cv-gate-risk-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 6px 8px;
  border-radius: 7px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  font-size: 11px;
  line-height: 1.42;
  color: var(--cv-fg-muted);
}

.cv-check-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cv-check-card {
  padding: 8px 9px;
  border-radius: 8px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cv-check-card.is-fail {
  border-color: var(--cv-warn-border);
}

.cv-check-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.cv-check-name-group {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.cv-check-name {
  font-size: 12px;
  font-weight: 650;
  color: var(--cv-fg);
}

.cv-check-ver {
  font-family: var(--cv-font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--cv-surface-subtle);
  color: var(--cv-fg-muted);
}

.cv-check-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--cv-font-mono);
  font-size: 10.5px;
  color: var(--cv-fg-muted);
}

.cv-check-pill {
  padding: 1px 6px;
  border-radius: 999px;
  font-family: var(--cv-font-mono);
  font-size: 10px;
  font-weight: 700;
}

.cv-check-pill--pass {
  background: var(--cv-locked-bg);
  color: var(--cv-locked-fg);
}

.cv-check-pill--fail {
  background: var(--cv-danger-bg);
  color: var(--cv-danger-fg);
}

.cv-check-pill--skip {
  background: var(--cv-draft-bg);
  color: var(--cv-draft-fg);
}

.cv-install-hint {
  font-family: var(--cv-font-mono);
  font-size: 10.5px;
  padding: 4px 7px;
  border-radius: 6px;
  background: var(--cv-bg);
  border: 1px dashed var(--cv-border-strong);
  color: var(--cv-fg-muted);
  word-break: break-all;
}

.cv-violation-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.cv-violation-card {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  border-left: 3px solid var(--cv-danger);
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.cv-violation-card.is-warning {
  border-left-color: var(--cv-warn-fg);
}

.cv-violation-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}

.cv-violation-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}

.cv-violation-loc {
  font-family: var(--cv-font-mono);
  font-size: 10.5px;
  font-weight: 650;
  color: var(--cv-fg);
  background: var(--cv-surface-subtle);
  padding: 1px 6px;
  border-radius: 4px;
  word-break: break-all;
  max-width: 100%;
}

.cv-violation-rule {
  font-family: var(--cv-font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--cv-bg);
  border: 1px solid var(--cv-border);
  color: var(--cv-fg-muted);
  word-break: break-word;
}

.cv-sev-pill {
  font-family: var(--cv-font-mono);
  font-size: 9.5px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  text-transform: uppercase;
}

.cv-sev-pill--error {
  background: var(--cv-danger-bg);
  color: var(--cv-danger-fg);
}

.cv-sev-pill--warning {
  background: var(--cv-warn-bg);
  color: var(--cv-warn-fg);
}

.cv-violation-msg {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--cv-fg);
  word-break: break-word;
}

.cv-violation-hint {
  font-size: 11px;
  line-height: 1.42;
  color: var(--cv-merged-fg);
  background: var(--cv-merged-bg);
  padding: 4px 7px;
  border-radius: 5px;
  word-break: break-word;
}

/* ---------- 3-Strike Circuit Breaker ---------- */
.cv-strike-bar {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}

.cv-strike-seg {
  height: 8px;
  border-radius: 999px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  transition: background 150ms ease, border-color 150ms ease;
}

.cv-strike-seg.is-warn {
  background: #F59E0B;
  border-color: #D97706;
}

.cv-strike-seg.is-danger {
  background: #DC2626;
  border-color: #B91C1C;
}

.cv-halt-banner {
  padding: 10px 11px;
  border-radius: 8px;
  background: var(--cv-danger-bg);
  border: 1.5px solid var(--cv-danger-border);
  color: var(--cv-danger-fg);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cv-halt-title {
  font-size: 12px;
  font-weight: 700;
}

.cv-halt-desc {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--cv-fg);
}

.cv-strike-history {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.cv-strike-event {
  padding: 7px 9px;
  border-radius: 7px;
  background: var(--cv-surface);
  border: 1px solid var(--cv-border);
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
}

.cv-strike-event-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-family: var(--cv-font-mono);
  font-size: 10.5px;
  color: var(--cv-fg-muted);
}

.cv-audit-notice {
  padding: 7px 9px;
  border-radius: 7px;
  background: var(--cv-blind-bg);
  border: 1px solid var(--cv-blind-border);
  color: var(--cv-blind-fg);
  font-size: 11px;
  line-height: 1.45;
}

.cv-error-banner {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--cv-danger-bg);
  border: 1px solid var(--cv-danger-border);
  color: var(--cv-danger-fg);
  font-size: 11.5px;
  line-height: 1.45;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.cv-details {
  border-radius: 8px;
  border: 1px solid var(--cv-border);
  background: var(--cv-surface);
  overflow: hidden;
}

.cv-details-summary {
  padding: 7px 10px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--cv-fg);
  cursor: pointer;
  user-select: none;
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cv-details-summary > :last-child {
  flex: 0 0 auto;
  white-space: nowrap;
}

.cv-details-summary::-webkit-details-marker {
  display: none;
}

.cv-details[open] .cv-details-summary {
  border-bottom: 1px solid var(--cv-border);
}

.cv-details .cv-code-preview {
  border: none;
  border-radius: 0;
  max-height: 240px;
}

/* ---------- v0.4.0 Live Mission Banner ---------- */
.cv-live-banner {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 7px 16px;
  background: var(--cv-surface-subtle);
  border-bottom: 1px solid var(--cv-border);
  z-index: 19;
}

.cv-live-banner-left,
.cv-live-banner-right,
.cv-live-switcher-host,
.cv-live-banner-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.cv-live-banner-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 650;
  white-space: nowrap;
}

.cv-live-banner-pill--in_progress {
  background: var(--cv-merged-bg);
  color: var(--cv-merged-fg);
}

.cv-live-banner-pill--needs_you {
  background: var(--cv-warn-bg);
  color: var(--cv-warn-fg);
  border: 1px solid var(--cv-warn-border);
}

.cv-live-banner-pill--waiting {
  background: var(--cv-draft-bg);
  color: var(--cv-draft-fg);
}

.cv-live-banner-pill--warning {
  background: var(--cv-warn-bg);
  color: var(--cv-warn-fg);
  border: 1px solid var(--cv-warn-border);
}

.cv-live-banner-pill--removed {
  background: var(--cv-draft-bg);
  color: var(--cv-fg-muted);
  border: 1px solid var(--cv-border);
}

.cv-live-banner-pill--truncated {
  background: var(--cv-draft-bg);
  color: var(--cv-fg-muted);
  font-weight: 500;
}

.cv-live-banner-note {
  font-size: 11.5px;
  color: var(--cv-fg-muted);
  max-width: 420px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cv-live-switcher {
  height: 28px;
  padding: 0 8px;
  font-size: 11.5px;
  max-width: 240px;
}
`

export function injectEditorStyles(): void {
  if (typeof document === 'undefined') return
  let existing = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null
  if (!existing) {
    existing = document.createElement('style')
    existing.id = STYLE_ELEMENT_ID
    document.head.appendChild(existing)
  }
  if (existing.textContent !== EDITOR_CSS) {
    existing.textContent = EDITOR_CSS
  }
}
