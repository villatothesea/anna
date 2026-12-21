/**
 * Zero-dependency, Shadow DOM-isolated Visual Pin Annotator Overlay script & HTML injector.
 *
 * Served by each local visual review proxy at `/__anna_visual_review__/overlay.js` and
 * injected into proxied/static HTML documents without leaking styles or polluting globals.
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
 * Builds the self-contained Shadow DOM Pin Annotator overlay script for a review session.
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
  if (window.__ANNA_VISUAL_REVIEW_MOUNTED__) return;
  window.__ANNA_VISUAL_REVIEW_MOUNTED__ = true;

  const CFG = ${safeConfig};
  const HOST_ID = "__anna_visual_review_host__";
  let mode = "browse"; // "browse" | "pin"
  let collapsed = false;
  let pins = [];
  let activeDraft = null; // { existingId?, x, y, clientX, clientY, pageX, pageY, selector, tagName, textSnippet, computedStyleSummary, rect, viewport, pageUrl, comment }
  let hoveredEl = null;
  let submitting = false;
  let toastTimer = null;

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
      .vr-toolbar {
        position: fixed;
        top: 12px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: auto;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 10px;
        border-radius: 999px;
        background: rgba(36, 41, 51, 0.94);
        border: 1px solid rgba(136, 192, 208, 0.35);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.36);
        color: #ECEFF4;
        font-size: 12px;
        line-height: 1;
        backdrop-filter: blur(10px);
        user-select: none;
        z-index: 4;
      }
      .vr-brand {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-weight: 600;
        color: #88C0D0;
        padding: 0 4px;
        max-width: 180px;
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
      .vr-seg {
        display: inline-flex;
        background: rgba(59, 66, 82, 0.85);
        border-radius: 999px;
        padding: 2px;
        gap: 2px;
      }
      .vr-btn {
        border: none;
        border-radius: 999px;
        padding: 6px 11px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        background: transparent;
        color: #D8DEE9;
        transition: background 120ms ease, color 120ms ease;
      }
      .vr-btn:hover { background: rgba(76, 86, 106, 0.7); color: #ECEFF4; }
      .vr-btn.active { background: #5E81AC; color: #ECEFF4; }
      .vr-btn.primary { background: #88C0D0; color: #2E3440; font-weight: 600; }
      .vr-btn.primary:hover { background: #8FBCBB; }
      .vr-btn.primary:disabled { opacity: 0.45; cursor: not-allowed; }
      .vr-btn.danger { color: #BF616A; }
      .vr-btn.danger:hover { background: rgba(191, 97, 106, 0.16); }
      .vr-btn-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        padding: 0;
        flex: none;
      }
      .vr-divider {
        width: 1px;
        height: 16px;
        background: rgba(216, 222, 233, 0.16);
        flex: none;
      }
      .vr-toolbar.hidden { display: none; }
      .vr-pins-layer.hidden { display: none; }
      .vr-mini-pill {
        position: fixed;
        right: 16px;
        bottom: 16px;
        pointer-events: auto;
        display: none;
        align-items: center;
        gap: 6px;
        padding: 7px 12px;
        border-radius: 999px;
        background: rgba(36, 41, 51, 0.88);
        border: 1px solid rgba(136, 192, 208, 0.35);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
        color: #ECEFF4;
        font-size: 12px;
        font-weight: 600;
        line-height: 1;
        backdrop-filter: blur(10px);
        cursor: pointer;
        user-select: none;
        opacity: 0.86;
        transition: opacity 120ms ease, background 120ms ease, transform 120ms ease;
        z-index: 4;
      }
      .vr-mini-pill:hover {
        opacity: 1;
        background: rgba(46, 52, 64, 0.96);
        transform: translateY(-1px);
      }
      .vr-mini-pill.visible { display: inline-flex; }
      .vr-count-mini {
        display: none;
        min-width: 18px;
        height: 18px;
        font-size: 11px;
        padding: 0 5px;
      }
      .vr-count-mini.visible { display: inline-flex; }
      .vr-count {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 22px;
        height: 22px;
        padding: 0 6px;
        border-radius: 999px;
        background: rgba(136, 192, 208, 0.18);
        color: #88C0D0;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }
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
      .vr-pins-layer {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2;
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
        top: 62px;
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

    const toolbar = document.createElement("div");
    toolbar.className = "vr-toolbar";
    toolbar.innerHTML = \`
      <span class="vr-brand" title="\${escapeHtml(CFG.targetLabel)}"><span class="vr-dot"></span><span>\${escapeHtml(CFG.title || "ANNA 批注")}</span></span>
      <span class="vr-seg">
        <button type="button" class="vr-btn active" data-act="mode-browse">浏览</button>
        <button type="button" class="vr-btn" data-act="mode-pin">落针批注</button>
      </span>
      <span class="vr-count" data-role="count">0</span>
      <button type="button" class="vr-btn primary" data-act="submit" disabled>汇总发给 Agent</button>
      <button type="button" class="vr-btn danger" data-act="clear">清空</button>
      <span class="vr-divider" aria-hidden="true"></span>
      <button type="button" class="vr-btn vr-btn-icon" data-act="collapse" title="收起批注条" aria-label="收起批注条">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3.5 8h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
        </svg>
      </button>
    \`;
    shadow.appendChild(toolbar);

    const miniPill = document.createElement("button");
    miniPill.type = "button";
    miniPill.className = "vr-mini-pill";
    miniPill.setAttribute("data-act", "expand");
    miniPill.title = "展开批注条";
    miniPill.setAttribute("aria-label", "展开批注条");
    miniPill.innerHTML = \`
      <span class="vr-dot"></span>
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

    const btnBrowse = toolbar.querySelector('[data-act="mode-browse"]');
    const btnPin = toolbar.querySelector('[data-act="mode-pin"]');
    const btnSubmit = toolbar.querySelector('[data-act="submit"]');
    const btnClear = toolbar.querySelector('[data-act="clear"]');
    const btnCollapse = toolbar.querySelector('[data-act="collapse"]');
    const countEl = toolbar.querySelector('[data-role="count"]');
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
      const left = Math.min(Math.max(12, draft.clientX + 14), Math.max(12, window.innerWidth - popW - 12));
      const top = Math.min(Math.max(58, draft.clientY + 14), Math.max(58, window.innerHeight - popH - 12));
      popover.style.left = left + "px";
      popover.style.top = top + "px";
      popover.style.display = "block";
      setTimeout(() => popInput.focus(), 0);
    }

    function renumberAndRenderPins() {
      pins = pins.map((p, idx) => Object.assign({}, p, { index: idx + 1 }));
      countEl.textContent = String(pins.length);
      miniCountEl.textContent = String(pins.length);
      miniCountEl.classList.toggle("visible", pins.length > 0);
      btnSubmit.disabled = submitting || pins.length === 0;
      pinsLayer.innerHTML = "";
      const curPath = currentPageUrl();
      for (const pin of pins) {
        if (pin.pageUrl && pin.pageUrl !== curPath) continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "vr-pin";
        btn.textContent = "#" + pin.index;
        btn.title = "#" + pin.index + ": " + pin.comment;
        const vx = Math.round(pin.x * window.innerWidth);
        const vy = Math.round(pin.y * window.innerHeight);
        btn.style.left = vx + "px";
        btn.style.top = vy + "px";
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          openPopoverForDraft({
            existingId: pin.id,
            x: pin.x,
            y: pin.y,
            clientX: vx,
            clientY: vy,
            selector: pin.selector,
            tagName: pin.tagName,
            textSnippet: pin.textSnippet,
            computedStyleSummary: pin.computedStyleSummary,
            rect: pin.rect,
            viewport: pin.viewport,
            pageUrl: pin.pageUrl,
            comment: pin.comment,
          });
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
      btnSubmit.textContent = "发送中…";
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
          : ("已汇总 " + count + " 条批注发给 Agent"));
      } catch (err) {
        showToast("发送失败: " + (err && err.message ? err.message : String(err)), true);
      } finally {
        submitting = false;
        btnSubmit.textContent = "汇总发给 Agent";
        btnSubmit.disabled = pins.length === 0;
      }
    }

    btnBrowse.addEventListener("click", () => setMode("browse"));
    btnPin.addEventListener("click", () => setMode("pin"));
    btnCollapse.addEventListener("click", () => setCollapsed(true));
    miniPill.addEventListener("click", () => setCollapsed(false));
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

    window.addEventListener("resize", () => renumberAndRenderPins());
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
