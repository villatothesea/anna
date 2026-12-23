/**
 * Zero-dependency, Shadow DOM-isolated Visual Pin Annotator Overlay V2 (Draggable Edge-Snapping Capsule).
 *
 * Served by each local visual review proxy at `/__anna_visual_review__/overlay.js` and
 * injected into proxied/static HTML documents without leaking styles or polluting globals.
 *
 * V2 UX:
 * - Starts unobtrusively as a compact edge-docked capsule on the right viewport edge in `browse` mode
 *   so it never obstructs page headers or intercepts clicks until the user expands/enables pin mode.
 * - Both the docked capsule and expanded panel support smooth pointer dragging with automatic
 *   magnetic left/right edge snapping and per-session position persistence (`sessionStorage`).
 * - Skips mounting inside nested iframes (`window.self !== window.top`).
 */

export const VISUAL_REVIEW_ROUTE_PREFIX = "/__anna_visual_review__";
export const VISUAL_REVIEW_OVERLAY_SCRIPT_PATH = `${VISUAL_REVIEW_ROUTE_PREFIX}/overlay.js`;
export const VISUAL_REVIEW_API_STATE_PATH = `${VISUAL_REVIEW_ROUTE_PREFIX}/api/state`;
export const VISUAL_REVIEW_API_PINS_PATH = `${VISUAL_REVIEW_ROUTE_PREFIX}/api/pins`;
export const VISUAL_REVIEW_API_SUBMIT_PATH = `${VISUAL_REVIEW_ROUTE_PREFIX}/api/submit`;
export const VISUAL_REVIEW_TOKEN_HEADER = "x-anna-vr-token";
export const VISUAL_REVIEW_SCRIPT_MARKER = 'data-anna-vr-script="1"';

export interface VisualReviewOverlayConfig {
  sessionId: string;
  sessionToken: string;
  title: string;
  targetLabel: string;
  conversationKey: string;
  autoSendToConversation: boolean;
}

/**
 * Safely injects the overlay `<script>` tag into an HTML document (idempotent).
 */
export function injectVisualReviewOverlayIntoHtml(html: string): string {
  if (html.includes(VISUAL_REVIEW_SCRIPT_MARKER)) {
    return html;
  }
  const tag = `<script src="${VISUAL_REVIEW_OVERLAY_SCRIPT_PATH}" defer ${VISUAL_REVIEW_SCRIPT_MARKER}></script>`;
  const bodyClose = /<\/body\s*>/i;
  if (bodyClose.test(html)) {
    return html.replace(bodyClose, `${tag}\n</body>`);
  }
  const htmlClose = /<\/html\s*>/i;
  if (htmlClose.test(html)) {
    return html.replace(htmlClose, `${tag}\n</html>`);
  }
  return `${html}\n${tag}`;
}

/**
 * Builds the self-contained Shadow DOM Pin Annotator V2 overlay script for a review session.
 */
export function buildVisualReviewOverlayScript(config: VisualReviewOverlayConfig): string {
  const safeConfig = JSON.stringify({
    sessionId: config.sessionId,
    token: config.sessionToken,
    title: config.title,
    targetLabel: config.targetLabel,
    conversationKey: config.conversationKey,
    autoSendToConversation: config.autoSendToConversation,
    statePath: VISUAL_REVIEW_API_STATE_PATH,
    pinsPath: VISUAL_REVIEW_API_PINS_PATH,
    submitPath: VISUAL_REVIEW_API_SUBMIT_PATH,
    tokenHeader: VISUAL_REVIEW_TOKEN_HEADER,
  }).replace(/</g, "\\u003c");

  return `(() => {
  try { if (window.self !== window.top) return; } catch (_) { return; }
  if (window.__ANNA_VISUAL_REVIEW_MOUNTED__) return;
  window.__ANNA_VISUAL_REVIEW_MOUNTED__ = true;

  const CFG = ${safeConfig};
  const HOST_ID = "__anna_visual_review_host__";
  const DOCK_STORAGE_KEY = "__anna_vr_dock_v2__:" + (CFG.sessionId || "default");
  const DRAG_THRESHOLD_PX = 5;

  let mode = "browse"; // "browse" | "pin"
  let collapsed = true; // V2 default: unobtrusive edge-docked capsule
  let dockSide = "right"; // "left" | "right"
  let dockYRatio = 0.42; // 0..1 vertical ratio
  let pins = [];
  let activeDraft = null;
  let hoveredEl = null;
  let submitting = false;
  let toastTimer = null;

  function loadPersistedDock() {
    try {
      if (typeof window.sessionStorage === "undefined") return;
      const raw = window.sessionStorage.getItem(DOCK_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.side === "left" || parsed.side === "right")) {
        dockSide = parsed.side;
      }
      if (parsed && typeof parsed.yRatio === "number" && isFinite(parsed.yRatio)) {
        dockYRatio = Math.min(0.92, Math.max(0.08, parsed.yRatio));
      }
    } catch {}
  }

  function savePersistedDock() {
    try {
      if (typeof window.sessionStorage === "undefined") return;
      window.sessionStorage.setItem(
        DOCK_STORAGE_KEY,
        JSON.stringify({ side: dockSide, yRatio: Math.round(dockYRatio * 1000) / 1000 }),
      );
    } catch {}
  }

  loadPersistedDock();

  const mount = () => {
    if (document.getElementById(HOST_ID)) return;
    const host = document.createElement("div");
    host.id = HOST_ID;
    host.setAttribute("data-anna-vr-ui", "1");
    host.style.cssText = "position:fixed;inset:0;z-index:2147483646;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;";
    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = \`
      :host { all: initial; }
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif; }
      .vr-mini-pill {
        position: fixed;
        pointer-events: auto;
        display: none;
        align-items: center;
        gap: 6px;
        height: 36px;
        padding: 0 12px 0 10px;
        border-radius: 999px;
        background: rgba(34, 40, 49, 0.92);
        border: 1px solid rgba(136, 192, 208, 0.4);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.34);
        color: #ECEFF4;
        font-size: 12px;
        font-weight: 600;
        line-height: 1;
        backdrop-filter: blur(12px);
        cursor: grab;
        user-select: none;
        touch-action: none;
        opacity: 0.9;
        z-index: 4;
        transition: left 220ms cubic-bezier(0.22, 1, 0.36, 1), top 160ms ease, opacity 120ms ease, background 120ms ease, border-radius 180ms ease;
      }
      .vr-mini-pill.dock-right {
        border-radius: 999px 0 0 999px;
        border-right-width: 0;
        padding-right: 11px;
      }
      .vr-mini-pill.dock-left {
        border-radius: 0 999px 999px 0;
        border-left-width: 0;
        padding-left: 11px;
      }
      .vr-mini-pill.dragging {
        cursor: grabbing;
        transition: none;
        border-radius: 999px;
        border-left-width: 1px;
        border-right-width: 1px;
        opacity: 1;
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
      }
      .vr-mini-pill:hover {
        opacity: 1;
        background: rgba(46, 52, 64, 0.97);
      }
      .vr-mini-pill.visible { display: inline-flex; }
      .vr-grip {
        display: inline-flex;
        align-items: center;
        color: rgba(216, 222, 233, 0.55);
        font-size: 11px;
        letter-spacing: -1px;
        cursor: grab;
      }
      .vr-toolbar {
        position: fixed;
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        gap: 9px;
        width: 296px;
        padding: 10px 11px;
        border-radius: 14px;
        background: rgba(34, 40, 49, 0.96);
        border: 1px solid rgba(136, 192, 208, 0.36);
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.44);
        color: #ECEFF4;
        font-size: 12px;
        line-height: 1.25;
        backdrop-filter: blur(14px);
        user-select: none;
        touch-action: none;
        z-index: 4;
        transition: left 220ms cubic-bezier(0.22, 1, 0.36, 1), top 160ms ease;
      }
      .vr-toolbar.dragging {
        transition: none;
        box-shadow: 0 20px 48px rgba(0, 0, 0, 0.54);
      }
      .vr-toolbar.hidden { display: none; }
      .vr-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        cursor: grab;
        padding-bottom: 2px;
      }
      .vr-head:active { cursor: grabbing; }
      .vr-brand {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-weight: 600;
        color: #88C0D0;
        min-width: 0;
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .vr-brand-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .vr-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #A3BE8C;
        flex: none;
      }
      .vr-dot.pin-active {
        background: #EBCB8B;
        box-shadow: 0 0 0 3px rgba(235, 203, 139, 0.22);
      }
      .vr-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .vr-seg {
        display: inline-flex;
        flex: 1;
        background: rgba(59, 66, 82, 0.85);
        border-radius: 999px;
        padding: 2px;
        gap: 2px;
      }
      .vr-seg .vr-btn {
        flex: 1;
        text-align: center;
      }
      .vr-btn {
        border: none;
        border-radius: 999px;
        padding: 6px 10px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        background: transparent;
        color: #D8DEE9;
        transition: background 120ms ease, color 120ms ease;
      }
      .vr-btn:hover { background: rgba(76, 86, 106, 0.72); color: #ECEFF4; }
      .vr-btn.active { background: #5E81AC; color: #ECEFF4; font-weight: 600; }
      .vr-btn.primary { background: #88C0D0; color: #242933; font-weight: 600; }
      .vr-btn.primary:hover { background: #8FBCBB; }
      .vr-btn.primary:disabled { opacity: 0.45; cursor: not-allowed; }
      .vr-btn.danger { color: #BF616A; }
      .vr-btn.danger:hover { background: rgba(191, 97, 106, 0.16); }
      .vr-btn-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        padding: 0;
        flex: none;
      }
      .vr-count {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 20px;
        height: 20px;
        padding: 0 6px;
        border-radius: 999px;
        background: rgba(136, 192, 208, 0.2);
        color: #88C0D0;
        font-size: 11px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }
      .vr-count-mini {
        display: none;
        min-width: 18px;
        height: 18px;
        font-size: 11px;
        padding: 0 5px;
      }
      .vr-count-mini.visible { display: inline-flex; }
      .vr-pin-list {
        display: none;
        flex-direction: column;
        gap: 4px;
        max-height: 136px;
        overflow-y: auto;
        padding: 4px 0 2px;
        border-top: 1px solid rgba(216, 222, 233, 0.12);
      }
      .vr-pin-list.has-items { display: flex; }
      .vr-pin-item {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 5px 7px;
        border-radius: 7px;
        background: rgba(59, 66, 82, 0.55);
        cursor: pointer;
        font-size: 11.5px;
        color: #ECEFF4;
      }
      .vr-pin-item:hover { background: rgba(76, 86, 106, 0.72); }
      .vr-pin-item-idx {
        font-weight: 700;
        color: #BF616A;
        flex: none;
      }
      .vr-pin-item-text {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .vr-pin-item-del {
        border: none;
        background: transparent;
        color: rgba(216, 222, 233, 0.65);
        cursor: pointer;
        padding: 0 4px;
        font-size: 13px;
        line-height: 1;
        flex: none;
      }
      .vr-pin-item-del:hover { color: #BF616A; }
      .vr-pins-layer {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2;
      }
      .vr-pins-layer.hidden { display: none; }
      .vr-hover-box {
        position: fixed;
        display: none;
        pointer-events: none;
        border: 2px solid #88C0D0;
        background: rgba(136, 192, 208, 0.12);
        border-radius: 3px;
        z-index: 1;
        transition: all 40ms linear;
      }
      .vr-hover-tip {
        position: absolute;
        left: 0;
        top: -24px;
        padding: 3px 7px;
        border-radius: 4px;
        background: #2E3440;
        color: #ECEFF4;
        font-size: 11px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        white-space: nowrap;
        max-width: 340px;
        overflow: hidden;
        text-overflow: ellipsis;
        box-shadow: 0 2px 8px rgba(0,0,0,0.35);
      }
      .vr-pin {
        position: fixed;
        transform: translate(-50%, -50%);
        pointer-events: auto;
        min-width: 26px;
        height: 26px;
        padding: 0 6px;
        border-radius: 999px;
        border: 2px solid #ECEFF4;
        background: #BF616A;
        color: #ECEFF4;
        font-size: 12px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
        transition: transform 100ms ease, background 100ms ease;
      }
      .vr-pin:hover { transform: translate(-50%, -50%) scale(1.12); background: #D08770; }
      .vr-popover {
        position: fixed;
        display: none;
        pointer-events: auto;
        width: 320px;
        padding: 12px;
        border-radius: 10px;
        background: #2E3440;
        border: 1px solid rgba(136, 192, 208, 0.4);
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
        color: #ECEFF4;
        z-index: 5;
      }
      .vr-pop-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;
        gap: 8px;
      }
      .vr-pop-title { font-size: 13px; font-weight: 700; color: #88C0D0; }
      .vr-pop-sel {
        font-size: 11px;
        color: #D8DEE9;
        opacity: 0.85;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        margin-bottom: 8px;
        padding: 4px 6px;
        border-radius: 5px;
        background: rgba(59, 66, 82, 0.8);
      }
      .vr-textarea {
        width: 100%;
        min-height: 76px;
        resize: vertical;
        border-radius: 7px;
        border: 1px solid #4C566A;
        background: #242933;
        color: #ECEFF4;
        padding: 8px;
        font-size: 13px;
        line-height: 1.45;
        outline: none;
      }
      .vr-textarea:focus { border-color: #88C0D0; }
      .vr-pop-actions {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-top: 10px;
        gap: 8px;
      }
      .vr-pop-right { display: flex; gap: 6px; }
      .vr-toast {
        position: fixed;
        top: 18px;
        left: 50%;
        transform: translateX(-50%);
        padding: 7px 14px;
        border-radius: 8px;
        background: rgba(46, 52, 64, 0.96);
        border: 1px solid rgba(163, 190, 140, 0.55);
        color: #ECEFF4;
        font-size: 12px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
        opacity: 0;
        pointer-events: none;
        transition: opacity 150ms ease;
        z-index: 6;
      }
      .vr-toast.show { opacity: 1; }
      .vr-toast.error { border-color: rgba(191, 97, 106, 0.7); color: #F8D7DA; }
    \`;
    shadow.appendChild(style);

    const hoverBox = document.createElement("div");
    hoverBox.className = "vr-hover-box";
    const hoverTip = document.createElement("div");
    hoverTip.className = "vr-hover-tip";
    hoverBox.appendChild(hoverTip);
    shadow.appendChild(hoverBox);

    const pinsLayer = document.createElement("div");
    pinsLayer.className = "vr-pins-layer";
    shadow.appendChild(pinsLayer);

    const submitLabel = CFG.autoSendToConversation ? "汇总发给 Agent" : "回传至输入框";
    const toolbar = document.createElement("div");
    toolbar.className = "vr-toolbar";
    toolbar.innerHTML = \`
      <div class="vr-head" data-role="drag-handle" title="拖动可吸附至左右屏幕边缘">
        <span class="vr-grip" aria-hidden="true">⋮⋮</span>
        <span class="vr-brand" title="\${escapeHtml(CFG.targetLabel)}"><span class="vr-dot" data-role="panel-dot"></span><span class="vr-brand-text">\${escapeHtml(CFG.title || "ANNA 批注")}</span></span>
        <button type="button" class="vr-btn vr-btn-icon" data-act="collapse" title="收起为贴边胶囊" aria-label="收起为贴边胶囊">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3.5 8h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
          </svg>
        </button>
      </div>
      <div class="vr-row">
        <span class="vr-seg">
          <button type="button" class="vr-btn active" data-act="mode-browse">浏览</button>
          <button type="button" class="vr-btn" data-act="mode-pin">落针批注</button>
        </span>
        <span class="vr-count" data-role="count">0</span>
      </div>
      <div class="vr-pin-list" data-role="pin-list"></div>
      <div class="vr-row">
        <button type="button" class="vr-btn primary" data-act="submit" disabled style="flex:1">\${submitLabel}</button>
        <button type="button" class="vr-btn danger" data-act="clear">清空</button>
      </div>
    \`;
    shadow.appendChild(toolbar);

    const miniPill = document.createElement("button");
    miniPill.type = "button";
    miniPill.className = "vr-mini-pill";
    miniPill.setAttribute("data-act", "expand");
    miniPill.title = "点击展开批注面板 · 按住拖动可吸附至左右边缘 (Alt+P 切换落针)";
    miniPill.setAttribute("aria-label", "展开批注胶囊");
    miniPill.innerHTML = \`
      <span class="vr-grip" aria-hidden="true">⋮⋮</span>
      <span class="vr-dot" data-role="mini-dot"></span>
      <span>批注</span>
      <span class="vr-count vr-count-mini" data-role="mini-count">0</span>
    \`;
    shadow.appendChild(miniPill);

    const popover = document.createElement("div");
    popover.className = "vr-popover";
    popover.innerHTML = \`
      <div class="vr-pop-head">
        <span class="vr-pop-title" data-role="pop-title">#1</span>
      </div>
      <div class="vr-pop-sel" data-role="pop-sel"></div>
      <textarea class="vr-textarea" data-role="pop-input" placeholder="输入这里的修改意见… (Ctrl+Enter 确认)"></textarea>
      <div class="vr-pop-actions">
        <button type="button" class="vr-btn danger" data-act="pop-delete" style="display:none">删除</button>
        <div class="vr-pop-right">
          <button type="button" class="vr-btn" data-act="pop-cancel">取消</button>
          <button type="button" class="vr-btn primary" data-act="pop-save">确定</button>
        </div>
      </div>
    \`;
    shadow.appendChild(popover);

    const toast = document.createElement("div");
    toast.className = "vr-toast";
    shadow.appendChild(toast);

    (document.documentElement || document.body).appendChild(host);

    const dragHandle = toolbar.querySelector('[data-role="drag-handle"]');
    const panelDot = toolbar.querySelector('[data-role="panel-dot"]');
    const miniDot = miniPill.querySelector('[data-role="mini-dot"]');
    const btnBrowse = toolbar.querySelector('[data-act="mode-browse"]');
    const btnPin = toolbar.querySelector('[data-act="mode-pin"]');
    const btnSubmit = toolbar.querySelector('[data-act="submit"]');
    const btnClear = toolbar.querySelector('[data-act="clear"]');
    const btnCollapse = toolbar.querySelector('[data-act="collapse"]');
    const countEl = toolbar.querySelector('[data-role="count"]');
    const pinListEl = toolbar.querySelector('[data-role="pin-list"]');
    const miniCountEl = miniPill.querySelector('[data-role="mini-count"]');

    const popTitle = popover.querySelector('[data-role="pop-title"]');
    const popSel = popover.querySelector('[data-role="pop-sel"]');
    const popInput = popover.querySelector('[data-role="pop-input"]');
    const popDelete = popover.querySelector('[data-act="pop-delete"]');
    const popCancel = popover.querySelector('[data-act="pop-cancel"]');
    const popSave = popover.querySelector('[data-act="pop-save"]');

    function escapeHtml(s) {
      return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }

    function showToast(msg, isError) {
      toast.textContent = msg;
      toast.className = "vr-toast show" + (isError ? " error" : "");
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toast.className = "vr-toast"; }, 2600);
    }

    function isOwnNode(node) {
      return node === host || (node instanceof Node && host.contains(node));
    }

    function measureBox(el, fallbackW, fallbackH) {
      try {
        const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        const w = r && r.width > 10 ? r.width : fallbackW;
        const h = r && r.height > 10 ? r.height : fallbackH;
        return { width: w, height: h };
      } catch {
        return { width: fallbackW, height: fallbackH };
      }
    }

    function applyDockPositions() {
      const vw = Math.max(320, window.innerWidth || 1280);
      const vh = Math.max(240, window.innerHeight || 800);

      // 1. Docked edge capsule position
      const pillSize = measureBox(miniPill, 96, 36);
      const pillTop = Math.round(
        Math.min(Math.max(12, dockYRatio * vh - pillSize.height / 2), Math.max(12, vh - pillSize.height - 12)),
      );
      const pillLeft = dockSide === "left" ? 0 : Math.max(0, Math.round(vw - pillSize.width));
      miniPill.style.left = pillLeft + "px";
      miniPill.style.top = pillTop + "px";
      miniPill.classList.toggle("dock-left", dockSide === "left");
      miniPill.classList.toggle("dock-right", dockSide === "right");
      miniPill.setAttribute("data-dock", dockSide);

      // 2. Expanded panel anchored inward from docked edge
      const panelSize = measureBox(toolbar, 296, 160);
      const panelTop = Math.round(
        Math.min(Math.max(12, dockYRatio * vh - panelSize.height / 2), Math.max(12, vh - panelSize.height - 12)),
      );
      const panelLeft =
        dockSide === "left"
          ? 12
          : Math.max(12, Math.round(vw - panelSize.width - 12));
      toolbar.style.left = panelLeft + "px";
      toolbar.style.top = panelTop + "px";
      toolbar.setAttribute("data-dock", dockSide);
    }

    let suppressNextPillClick = false;

    function attachEdgeDrag(targetEl, handleEl, options) {
      let dragging = false;
      let moved = false;
      let startX = 0;
      let startY = 0;
      let originLeft = 0;
      let originTop = 0;
      let curLeft = 0;
      let curTop = 0;
      let activePointerId = null;

      function onDown(ev) {
        if (ev.button !== undefined && ev.button !== 0) return;
        if (options && options.ignoreSelector && ev.target && ev.target.closest) {
          if (ev.target.closest(options.ignoreSelector)) return;
        }
        const rect = targetEl.getBoundingClientRect ? targetEl.getBoundingClientRect() : null;
        const parsedLeft = parseFloat(targetEl.style.left);
        const parsedTop = parseFloat(targetEl.style.top);
        originLeft = isFinite(parsedLeft) ? parsedLeft : (rect ? rect.left : 0);
        originTop = isFinite(parsedTop) ? parsedTop : (rect ? rect.top : 0);
        curLeft = originLeft;
        curTop = originTop;
        startX = ev.clientX || 0;
        startY = ev.clientY || 0;
        dragging = true;
        moved = false;
        activePointerId = ev.pointerId !== undefined ? ev.pointerId : null;
        if (activePointerId !== null && typeof handleEl.setPointerCapture === "function") {
          try { handleEl.setPointerCapture(activePointerId); } catch {}
        }
      }

      function onMove(ev) {
        if (!dragging) return;
        const cx = ev.clientX || 0;
        const cy = ev.clientY || 0;
        const dx = cx - startX;
        const dy = cy - startY;
        if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        if (!moved) {
          moved = true;
          targetEl.classList.add("dragging");
        }
        const vw = Math.max(320, window.innerWidth || 1280);
        const vh = Math.max(240, window.innerHeight || 800);
        const box = measureBox(targetEl, options.fallbackW, options.fallbackH);
        curLeft = Math.min(Math.max(4, originLeft + dx), Math.max(4, vw - box.width - 4));
        curTop = Math.min(Math.max(8, originTop + dy), Math.max(8, vh - box.height - 8));
        targetEl.style.left = Math.round(curLeft) + "px";
        targetEl.style.top = Math.round(curTop) + "px";
      }

      function onUp() {
        if (!dragging) return;
        dragging = false;
        if (activePointerId !== null && typeof handleEl.releasePointerCapture === "function") {
          try { handleEl.releasePointerCapture(activePointerId); } catch {}
        }
        activePointerId = null;
        if (!moved) return;
        targetEl.classList.remove("dragging");
        if (options && options.suppressClickAfterDrag) {
          suppressNextPillClick = true;
        }
        const vw = Math.max(320, window.innerWidth || 1280);
        const vh = Math.max(240, window.innerHeight || 800);
        const box = measureBox(targetEl, options.fallbackW, options.fallbackH);
        const centerX = curLeft + box.width / 2;
        const centerY = curTop + box.height / 2;
        dockSide = centerX < vw / 2 ? "left" : "right";
        dockYRatio = Math.min(0.92, Math.max(0.08, centerY / vh));
        savePersistedDock();
        applyDockPositions();
      }

      handleEl.addEventListener("pointerdown", onDown);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    }

    attachEdgeDrag(miniPill, miniPill, {
      fallbackW: 96,
      fallbackH: 36,
      suppressClickAfterDrag: true,
    });
    if (dragHandle) {
      attachEdgeDrag(toolbar, dragHandle, {
        fallbackW: 296,
        fallbackH: 160,
        ignoreSelector: '[data-act="collapse"]',
      });
    }

    function cssEscapeSafe(val) {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(val);
      return String(val).replace(/[^a-zA-Z0-9_-]/g, "\\\\$&");
    }

    function buildConciseSelector(el) {
      if (!(el instanceof Element)) return "body";
      if (el.id) {
        const idSel = "#" + cssEscapeSafe(el.id);
        try {
          if (document.querySelectorAll(idSel).length === 1) return idSel;
        } catch {}
      }
      const testId = el.getAttribute("data-testid") || el.getAttribute("data-test");
      if (testId && testId.length <= 64) {
        const attrSel = '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
        try {
          if (document.querySelectorAll(attrSel).length === 1) return attrSel;
        } catch {}
      }
      const parts = [];
      let cur = el;
      let depth = 0;
      while (cur && cur.nodeType === 1 && depth < 5) {
        const tag = cur.tagName.toLowerCase();
        if (tag === "html" || tag === "body") {
          parts.unshift(tag);
          break;
        }
        let seg = tag;
        if (cur.id) {
          seg = "#" + cssEscapeSafe(cur.id);
          parts.unshift(seg);
          break;
        }
        const clsList = Array.from(cur.classList || [])
          .filter((c) => c && c.length <= 36 && !/^__anna/.test(c))
          .slice(0, 2);
        if (clsList.length > 0) {
          seg += "." + clsList.map(cssEscapeSafe).join(".");
        }
        const parent = cur.parentElement;
        if (parent) {
          const sameTag = Array.from(parent.children).filter((ch) => ch.tagName === cur.tagName);
          if (sameTag.length > 1) {
            seg += ":nth-of-type(" + (sameTag.indexOf(cur) + 1) + ")";
          }
        }
        parts.unshift(seg);
        const candidate = parts.join(" > ");
        try {
          if (document.querySelectorAll(candidate).length === 1) return candidate;
        } catch {}
        cur = parent;
        depth++;
      }
      return parts.join(" > ") || el.tagName.toLowerCase();
    }

    function collectTextSnippet(el) {
      const raw = (el.innerText || el.textContent || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("alt") || el.getAttribute("title") || "").replace(/\\s+/g, " ").trim();
      return raw.length > 180 ? raw.slice(0, 179) + "…" : raw;
    }

    function collectStyleSummary(el, rect) {
      const cs = window.getComputedStyle(el);
      const items = [Math.round(rect.width) + "x" + Math.round(rect.height) + "px"];
      if (cs.display && cs.display !== "block") items.push("display:" + cs.display);
      if (cs.fontSize) items.push("font:" + cs.fontSize + "/" + cs.lineHeight + " " + cs.fontWeight);
      if (cs.color) items.push("color:" + cs.color);
      if (cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") {
        items.push("bg:" + cs.backgroundColor);
      }
      if (cs.borderRadius && cs.borderRadius !== "0px") items.push("radius:" + cs.borderRadius);
      if (cs.padding && cs.padding !== "0px") items.push("pad:" + cs.padding);
      return items.join("; ");
    }

    function currentPageUrl() {
      return (window.location.pathname || "/") + (window.location.search || "") + (window.location.hash || "");
    }

    function setMode(nextMode) {
      mode = nextMode;
      btnBrowse.classList.toggle("active", mode === "browse");
      btnPin.classList.toggle("active", mode === "pin");
      if (panelDot) panelDot.classList.toggle("pin-active", mode === "pin");
      if (miniDot) miniDot.classList.toggle("pin-active", mode === "pin");
      if (mode !== "pin") {
        hoverBox.style.display = "none";
        hoveredEl = null;
      }
    }

    function setCollapsed(nextCollapsed) {
      collapsed = Boolean(nextCollapsed);
      toolbar.classList.toggle("hidden", collapsed);
      pinsLayer.classList.toggle("hidden", collapsed);
      miniPill.classList.toggle("visible", collapsed);
      if (collapsed) {
        hoverBox.style.display = "none";
        hoveredEl = null;
        closePopover();
      }
      applyDockPositions();
    }

    function closePopover() {
      activeDraft = null;
      popover.style.display = "none";
    }

    function openPopoverForDraft(draft) {
      activeDraft = draft;
      const num = draft.existingId ? (pins.findIndex((p) => p.id === draft.existingId) + 1) : (pins.length + 1);
      popTitle.textContent = "#" + num + " <" + draft.tagName + ">";
      popSel.textContent = draft.selector;
      popSel.title = draft.selector;
      popInput.value = draft.comment || "";
      popDelete.style.display = draft.existingId ? "inline-flex" : "none";
      const popW = 320;
      const popH = 210;
      const vw = Math.max(340, window.innerWidth || 1280);
      const vh = Math.max(240, window.innerHeight || 800);
      const left = Math.min(Math.max(12, draft.clientX + 14), Math.max(12, vw - popW - 12));
      const top = Math.min(Math.max(16, draft.clientY + 14), Math.max(16, vh - popH - 12));
      popover.style.left = left + "px";
      popover.style.top = top + "px";
      popover.style.display = "block";
      setTimeout(() => popInput.focus(), 0);
    }

    function resolvePinScreenPos(pin) {
      const vw = Math.max(1, window.innerWidth || 1280);
      const vh = Math.max(1, window.innerHeight || 800);
      if (pin.selector && typeof document.querySelectorAll === "function") {
        try {
          const matches = document.querySelectorAll(pin.selector);
          if (matches && matches.length === 1 && matches[0] && typeof matches[0].getBoundingClientRect === "function") {
            const r = matches[0].getBoundingClientRect();
            if (r && (r.width > 0 || r.height > 0)) {
              return {
                x: Math.round(r.left + Math.min(r.width * 0.5, Math.max(0, r.width))),
                y: Math.round(r.top + Math.min(r.height * 0.5, Math.max(0, r.height))),
              };
            }
          }
        } catch {}
      }
      return {
        x: Math.round(pin.x * vw),
        y: Math.round(pin.y * vh),
      };
    }

    function openPinEditor(pin) {
      const pos = resolvePinScreenPos(pin);
      openPopoverForDraft({
        existingId: pin.id,
        x: pin.x,
        y: pin.y,
        clientX: pos.x,
        clientY: pos.y,
        selector: pin.selector,
        tagName: pin.tagName,
        textSnippet: pin.textSnippet,
        computedStyleSummary: pin.computedStyleSummary,
        rect: pin.rect,
        viewport: pin.viewport,
        pageUrl: pin.pageUrl,
        comment: pin.comment,
      });
    }

    function renderPinList() {
      if (!pinListEl) return;
      pinListEl.innerHTML = "";
      pinListEl.classList.toggle("has-items", pins.length > 0);
      for (const pin of pins) {
        const row = document.createElement("div");
        row.className = "vr-pin-item";
        const idxSpan = document.createElement("span");
        idxSpan.className = "vr-pin-item-idx";
        idxSpan.textContent = "#" + pin.index;
        const txtSpan = document.createElement("span");
        txtSpan.className = "vr-pin-item-text";
        txtSpan.textContent = pin.comment || ("<" + pin.tagName + ">");
        txtSpan.title = "#" + pin.index + " <" + pin.tagName + "> " + (pin.comment || "");
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "vr-pin-item-del";
        delBtn.textContent = "×";
        delBtn.title = "删除该条批注";
        delBtn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          pins = pins.filter((p) => p.id !== pin.id);
          if (activeDraft && activeDraft.existingId === pin.id) closePopover();
          renumberAndRenderPins();
          void syncPinsToDaemon();
        });
        row.addEventListener("click", () => {
          openPinEditor(pin);
        });
        row.appendChild(idxSpan);
        row.appendChild(txtSpan);
        row.appendChild(delBtn);
        pinListEl.appendChild(row);
      }
    }

    function renumberAndRenderPins() {
      pins = pins.map((p, idx) => Object.assign({}, p, { index: idx + 1 }));
      countEl.textContent = String(pins.length);
      miniCountEl.textContent = String(pins.length);
      miniCountEl.classList.toggle("visible", pins.length > 0);
      btnSubmit.disabled = submitting || pins.length === 0;
      renderPinList();
      pinsLayer.innerHTML = "";
      const curPath = currentPageUrl();
      for (const pin of pins) {
        if (pin.pageUrl && pin.pageUrl !== curPath) continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "vr-pin";
        btn.textContent = "#" + pin.index;
        btn.title = "#" + pin.index + ": " + pin.comment;
        const pos = resolvePinScreenPos(pin);
        btn.style.left = pos.x + "px";
        btn.style.top = pos.y + "px";
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          openPinEditor(pin);
        });
        pinsLayer.appendChild(btn);
      }
    }

    async function syncPinsToDaemon() {
      try {
        await fetch(CFG.pinsPath, {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            [CFG.tokenHeader]: CFG.token,
          },
          body: JSON.stringify({ pins }),
        });
      } catch {
        // Non-fatal sync failure; submit will send full pins payload
      }
    }

    async function hydrateFromDaemon() {
      try {
        const res = await fetch(CFG.statePath, {
          headers: { [CFG.tokenHeader]: CFG.token },
        });
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.pins)) {
          pins = data.pins;
          renumberAndRenderPins();
        }
      } catch {}
    }

    async function submitPins() {
      if (submitting || pins.length === 0) return;
      submitting = true;
      btnSubmit.disabled = true;
      btnSubmit.textContent = "回传中…";
      try {
        const res = await fetch(CFG.submitPath, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [CFG.tokenHeader]: CFG.token,
          },
          body: JSON.stringify({
            pins,
            pageUrl: currentPageUrl(),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || ("HTTP " + res.status));
        }
        const count = pins.length;
        pins = [];
        closePopover();
        renumberAndRenderPins();
        showToast(data.submission && data.submission.autoSent
          ? ("已发送 " + count + " 条批注到目标会话")
          : ("已生成 " + count + " 条批注胶囊至 ANNA 输入框"));
      } catch (err) {
        showToast("发送失败: " + (err && err.message ? err.message : String(err)), true);
      } finally {
        submitting = false;
        btnSubmit.textContent = submitLabel;
        btnSubmit.disabled = pins.length === 0;
      }
    }

    btnBrowse.addEventListener("click", () => setMode("browse"));
    btnPin.addEventListener("click", () => setMode("pin"));
    btnCollapse.addEventListener("click", () => setCollapsed(true));
    miniPill.addEventListener("click", () => {
      if (suppressNextPillClick) {
        suppressNextPillClick = false;
        return;
      }
      setCollapsed(false);
    });
    btnSubmit.addEventListener("click", () => { void submitPins(); });
    btnClear.addEventListener("click", () => {
      pins = [];
      closePopover();
      renumberAndRenderPins();
      void syncPinsToDaemon();
      showToast("已清空当前批注");
    });

    popCancel.addEventListener("click", closePopover);
    popDelete.addEventListener("click", () => {
      if (activeDraft && activeDraft.existingId) {
        pins = pins.filter((p) => p.id !== activeDraft.existingId);
        closePopover();
        renumberAndRenderPins();
        void syncPinsToDaemon();
      }
    });
    const saveCurrentDraft = () => {
      if (!activeDraft) return;
      const comment = popInput.value.trim();
      if (!comment) {
        popInput.focus();
        return;
      }
      if (activeDraft.existingId) {
        pins = pins.map((p) => (p.id === activeDraft.existingId ? Object.assign({}, p, { comment }) : p));
      } else {
        pins.push({
          id: "pin_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
          index: pins.length + 1,
          x: activeDraft.x,
          y: activeDraft.y,
          selector: activeDraft.selector,
          tagName: activeDraft.tagName,
          textSnippet: activeDraft.textSnippet,
          computedStyleSummary: activeDraft.computedStyleSummary,
          comment,
          viewport: activeDraft.viewport,
          rect: activeDraft.rect,
          pageUrl: activeDraft.pageUrl,
          createdAt: Date.now(),
        });
      }
      closePopover();
      renumberAndRenderPins();
      void syncPinsToDaemon();
    };
    popSave.addEventListener("click", saveCurrentDraft);
    popInput.addEventListener("keydown", (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
        ev.preventDefault();
        saveCurrentDraft();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        closePopover();
      }
    });

    window.addEventListener("mousemove", (ev) => {
      if (collapsed || mode !== "pin" || activeDraft) {
        hoverBox.style.display = "none";
        return;
      }
      const target = document.elementFromPoint(ev.clientX, ev.clientY);
      if (!target || isOwnNode(target)) {
        hoverBox.style.display = "none";
        hoveredEl = null;
        return;
      }
      hoveredEl = target;
      const r = target.getBoundingClientRect();
      hoverBox.style.display = "block";
      hoverBox.style.left = Math.max(0, r.left) + "px";
      hoverBox.style.top = Math.max(0, r.top) + "px";
      hoverBox.style.width = Math.max(2, r.width) + "px";
      hoverBox.style.height = Math.max(2, r.height) + "px";
      hoverTip.textContent = target.tagName.toLowerCase() + " · " + Math.round(r.width) + "x" + Math.round(r.height);
    }, true);

    window.addEventListener("click", (ev) => {
      if (collapsed || mode !== "pin") return;
      const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
      if (path.some(isOwnNode) || isOwnNode(ev.target)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const el = document.elementFromPoint(ev.clientX, ev.clientY) || hoveredEl || document.body;
      if (!el || isOwnNode(el)) return;
      const rect = el.getBoundingClientRect();
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      openPopoverForDraft({
        x: Math.min(1, Math.max(0, ev.clientX / vw)),
        y: Math.min(1, Math.max(0, ev.clientY / vh)),
        clientX: ev.clientX,
        clientY: ev.clientY,
        selector: buildConciseSelector(el),
        tagName: el.tagName.toLowerCase(),
        textSnippet: collectTextSnippet(el),
        computedStyleSummary: collectStyleSummary(el, rect),
        rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
        viewport: {
          width: vw,
          height: vh,
          devicePixelRatio: window.devicePixelRatio || 1,
          scrollX: window.scrollX || 0,
          scrollY: window.scrollY || 0,
        },
        pageUrl: currentPageUrl(),
        comment: "",
      });
    }, true);

    window.addEventListener("keydown", (ev) => {
      if (ev.altKey && (ev.key === "p" || ev.key === "P")) {
        ev.preventDefault();
        if (collapsed) {
          setCollapsed(false);
          setMode("pin");
        } else {
          setMode(mode === "pin" ? "browse" : "pin");
        }
      } else if (ev.key === "Escape" && activeDraft) {
        closePopover();
      }
    });

    window.addEventListener("resize", () => {
      applyDockPositions();
      renumberAndRenderPins();
    });
    window.addEventListener("scroll", () => {
      if (!collapsed && pins.length > 0) renumberAndRenderPins();
    }, true);
    window.addEventListener("popstate", () => renumberAndRenderPins());
    window.addEventListener("hashchange", () => renumberAndRenderPins());

    setMode(mode);
    setCollapsed(collapsed);
    void hydrateFromDaemon();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
})();
`;
}
