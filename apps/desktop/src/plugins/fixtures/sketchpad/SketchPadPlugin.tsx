/**
 * Sketch Pad — minimal self-drawn `<Canvas>` example plugin for the ANNA right-panel protocol.
 * Exercises: registration, theme tokens, full-size canvas + pointer/wheel/keys, persisted state,
 * project save/open, PNG/SVG export, bus commands, Sidechat context/actions and native math labels.
 * Not shipped: kept as the protocol test fixture (its drawing role moved into ANNA MathField).
 */
import { Canvas, effect, keymap, signal, Text, View } from "nsh";
import type { CanvasRenderingContext2D, ViewRef } from "nsh";
import {
  definePlugin,
  drawMathFallback,
  drawMathLayout,
  mathFallbackToSvg,
  mathLayoutToSvgGroup,
  type AnnaPluginHostApi,
  type AnnaPluginPanelProps,
  type AnnaPluginPanelSize,
  type AnnaPluginTheme,
  type PluginJsonValue,
  type PluginMathLayout,
  type PluginSettingsValues,
} from "../../sdk";
import {
  UNIT_PX,
  addPoint,
  areaTex,
  deserializeSketch,
  emptySketch,
  hitTest,
  movePoint,
  removePoints,
  screenToWorld,
  selectionItems,
  serializeSketch,
  sketchToSvg,
  summarize,
  worldToScreen,
  zoomAt,
  type SketchState,
} from "./sketchModel";

export const SKETCHPAD_PLUGIN_ID = "anna.sketchpad";

const STRINGS = {
  zh: {
    points: (n: number) => `${n} 个点`,
    hint: "单击添加点 · 拖动移动 · 滚轮平移 / Ctrl+滚轮缩放 · Del 删除",
    clear: "清空",
    copySvg: "复制 SVG",
    exportPng: "导出 PNG",
    save: "保存",
    open: "打开",
    copied: "SVG 已复制到剪贴板",
    saved: (p: string) => `已保存：${p}`,
    exported: (p: string) => `已导出：${p}`,
    opened: "工程已载入",
    failed: (m: string) => `失败：${m}`,
    mathNative: "公式：RaTeX 原生",
    mathFallback: "公式：文本回退",
  },
  en: {
    points: (n: number) => `${n} point${n === 1 ? "" : "s"}`,
    hint: "Click to add · drag to move · wheel pans / Ctrl+wheel zooms · Del deletes",
    clear: "Clear",
    copySvg: "Copy SVG",
    exportPng: "Export PNG",
    save: "Save",
    open: "Open",
    copied: "SVG copied to clipboard",
    saved: (p: string) => `Saved: ${p}`,
    exported: (p: string) => `Exported: ${p}`,
    opened: "Project loaded",
    failed: (m: string) => `Failed: ${m}`,
    mathNative: "Math: native RaTeX",
    mathFallback: "Math: text fallback",
  },
} as const;

const CAPTURED_KEYS = ["delete", "backspace", "escape", "left", "right", "up", "down", "shift+left", "shift+right", "shift+up", "shift+down"] as const;

function svgColors(t: AnnaPluginTheme) {
  return {
    background: t.colors.background,
    grid: t.colors.grid,
    stroke: t.colors.accent,
    fill: t.colors.accentTint,
    point: t.colors.text,
    selected: t.colors.accent,
    text: t.colors.text,
  };
}

export interface SketchDisplayOptions {
  showGrid: boolean;
  snapToGrid: boolean;
  pointSize: number;
  labelMode: "name" | "coords" | "none";
}

export function sketchOptions(v: PluginSettingsValues): SketchDisplayOptions {
  return {
    showGrid: v.showGrid !== false,
    snapToGrid: v.snapToGrid === true,
    pointSize: typeof v.pointSize === "number" ? v.pointSize : 4.5,
    labelMode: v.labelMode === "coords" || v.labelMode === "none" ? v.labelMode : "name",
  };
}

/** Snaps world coordinates to the half-unit grid when enabled. */
export function snapPoint(o: SketchDisplayOptions, p: { x: number; y: number }): { x: number; y: number } {
  return o.snapToGrid ? { x: Math.round(p.x * 2) / 2, y: Math.round(p.y * 2) / 2 } : p;
}

/** Paints the sketch; shared by the on-screen canvas and the off-screen PNG export. */
function paint(cx: CanvasRenderingContext2D, size: AnnaPluginPanelSize, t: AnnaPluginTheme, s: SketchState, math: { tex: string | null; layout: PluginMathLayout | null }, labelSize: number, o: SketchDisplayOptions): void {
  const { width: w, height: h } = size;
  cx.fillStyle = t.colors.background;
  cx.fillRect(0, 0, w, h);

  // grid (adaptive spacing) + axes
  let step = UNIT_PX * s.view.zoom;
  while (step < 18) step *= 2;
  while (step > 96) step /= 2;
  const opts = o;
  const origin = worldToScreen(s.view, size, { x: 0, y: 0 });
  cx.lineWidth = 1;
  if (opts.showGrid) {
    cx.strokeStyle = t.colors.grid;
    cx.beginPath();
    for (let x = ((origin.x % step) + step) % step; x < w; x += step) {
      cx.moveTo(Math.round(x) + 0.5, 0);
      cx.lineTo(Math.round(x) + 0.5, h);
    }
    for (let y = ((origin.y % step) + step) % step; y < h; y += step) {
      cx.moveTo(0, Math.round(y) + 0.5);
      cx.lineTo(w, Math.round(y) + 0.5);
    }
    cx.stroke();
  }
  cx.strokeStyle = t.colors.borderStrong;
  cx.beginPath();
  cx.moveTo(0, Math.round(origin.y) + 0.5);
  cx.lineTo(w, Math.round(origin.y) + 0.5);
  cx.moveTo(Math.round(origin.x) + 0.5, 0);
  cx.lineTo(Math.round(origin.x) + 0.5, h);
  cx.stroke();

  // polygon
  const sp = s.points.map((p) => ({ p, s: worldToScreen(s.view, size, p) }));
  if (sp.length >= 2) {
    cx.beginPath();
    sp.forEach((q, i) => (i === 0 ? cx.moveTo(q.s.x, q.s.y) : cx.lineTo(q.s.x, q.s.y)));
    if (sp.length >= 3) {
      cx.closePath();
      cx.fillStyle = t.colors.accentTint;
      cx.fill();
    }
    cx.strokeStyle = t.colors.accent;
    cx.lineWidth = 2;
    cx.lineJoin = "round";
    cx.stroke();
  }

  // points + labels
  cx.font = `600 ${labelSize}px ${t.fontSans}`;
  cx.textBaseline = "alphabetic";
  cx.textAlign = "left";
  for (const q of sp) {
    const sel = q.p.id === s.selectedId;
    const r = opts.pointSize;
    if (sel) {
      cx.beginPath();
      cx.arc(q.s.x, q.s.y, r + 5.5, 0, Math.PI * 2);
      cx.fillStyle = t.colors.accentTint;
      cx.fill();
    }
    cx.beginPath();
    cx.arc(q.s.x, q.s.y, sel ? r + 1.5 : r, 0, Math.PI * 2);
    cx.fillStyle = sel ? t.colors.accent : t.colors.text;
    cx.fill();
    if (opts.labelMode !== "none") {
      cx.fillStyle = t.colors.text;
      cx.fillText(opts.labelMode === "coords" ? `${q.p.label}(${q.p.x}, ${q.p.y})` : q.p.label, q.s.x + r + 4, q.s.y - r - 4);
    }
  }

  // live area formula (RaTeX native when available, readable text otherwise)
  if (math.tex) {
    const fontSize = labelSize + 3;
    if (math.layout) drawMathLayout(cx, math.layout, 12, 14 + math.layout.height, t.colors.text);
    else drawMathFallback(cx, math.tex, 12, 14 + fontSize, fontSize, t.colors.text, t.fontSans);
  }
}

function ToolButton(props: { label: string; testID: string; theme: () => AnnaPluginTheme; onPress: () => void; disabled?: boolean }) {
  return (
    <View
      role="button"
      testID={props.testID}
      disabled={props.disabled}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: props.theme().colors.hover }}
      style={{
        paddingHorizontal: 8,
        height: 24,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: props.theme().colors.border,
        borderRadius: props.theme().radius.sm,
        backgroundColor: props.theme().colors.surface,
        opacity: props.disabled ? 0.45 : 1,
        cursor: "pointer",
      }}
    >
      <Text style={{ fontSize: 11, fontWeight: "600", color: props.theme().colors.text }}>{props.label}</Text>
    </View>
  );
}

export const sketchPadPlugin = definePlugin<PluginJsonValue>({
  manifest: {
    id: SKETCHPAD_PLUGIN_ID,
    name: "Sketch Pad",
    nameI18n: { zh: "草图画板", en: "Sketch Pad" },
    version: "0.1.0",
    protocol: 1,
    icon: { kind: "builtin", name: "widget" },
    description: "Minimal self-drawn canvas plugin (reference implementation of the ANNA plugin protocol).",
    descriptionI18n: {
      zh: "最小自绘 Canvas 示例：点 / 多边形 / 实时面积公式，验证插件协议全链路。",
      en: "Minimal self-drawn canvas: points, polygon and a live area formula — protocol reference.",
    },
    capabilities: ["canvas", "storage", "files.project", "files.export", "files.locate", "bus", "sidechat", "math"],
    entry: { kind: "builtin" },
    projectFile: { extension: "annasketch", label: "Sketch" },
    author: "ANNA",
    settings: [
      { key: "showGrid", type: "boolean", default: true, label: "Show grid", labelI18n: { zh: "显示网格" } },
      {
        key: "snapToGrid",
        type: "boolean",
        default: false,
        label: "Snap to half-unit grid",
        labelI18n: { zh: "吸附到半格" },
        description: "New and dragged points snap to 0.5 units.",
        descriptionI18n: { zh: "新增 / 拖动的点吸附到 0.5 单位网格。" },
      },
      { key: "pointSize", type: "number", default: 4.5, min: 3, max: 10, step: 0.5, label: "Point radius", labelI18n: { zh: "点半径" } },
      {
        key: "labelMode",
        type: "select",
        default: "name",
        label: "Point labels",
        labelI18n: { zh: "点标签" },
        options: [
          { value: "name", label: "Name", labelI18n: { zh: "名称" } },
          { value: "coords", label: "Name + coords", labelI18n: { zh: "名称 + 坐标" } },
          { value: "none", label: "Hidden", labelI18n: { zh: "隐藏" } },
        ],
      },
    ],
  },
  stateSchemaVersion: 1,
  mount(host: AnnaPluginHostApi) {
    const state = signal<SketchState>(emptySketch());
    const status = signal<string>("");
    const str = () => STRINGS[host.locale()];

    const commit = (next: SketchState, opts?: { contextChanged?: boolean }) => {
      state.set(next);
      host.requestPersist();
      if (opts?.contextChanged !== false) host.sidechat.notifyContextChanged();
    };
    const report = (msg: string) => status.set(msg);
    const fail = (err: unknown) => report(str().failed(err instanceof Error ? err.message : String(err)));

    const mathFor = async (tex: string | null) => (tex ? host.math.typeset(tex, { fontSize: host.theme.fontSize(12) + 3 }) : null);

    const buildSvg = async (size: AnnaPluginPanelSize) => {
      const t = host.theme.tokens();
      const s = state();
      const tex = areaTex(s.points);
      const fontSize = host.theme.fontSize(12) + 3;
      let extra = "";
      if (tex) {
        const layout = await mathFor(tex);
        extra = layout ? mathLayoutToSvgGroup(layout, 12, 14 + layout.height, t.colors.text) : mathFallbackToSvg(tex, 12, 14 + fontSize, fontSize, t.colors.text);
      }
      return sketchToSvg(s, size, svgColors(t), extra);
    };
    const exportSize = () => {
      const s = host.panel.size();
      return s.width > 0 && s.height > 0 ? s : { width: 640, height: 480 };
    };

    const actions = {
      clear: () => commit({ ...emptySketch(), view: state().view }),
      copySvg: async () => {
        try {
          await host.files.exportSvg(await buildSvg(exportSize()), { target: "clipboard" });
          report(str().copied);
        } catch (err) {
          fail(err);
        }
      },
      exportPng: async () => {
        try {
          const size = exportSize();
          const tex = areaTex(state().points);
          const layout = await mathFor(tex);
          const res = await host.files.exportPng(
            { ...size, scale: 2, draw: (cx, sz) => paint(cx, sz, host.theme.tokens(), state(), { tex, layout }, host.theme.fontSize(12), sketchOptions(host.settings.values())) },
            { target: "file", name: "sketch" },
          );
          if (res.path) {
            report(str().exported(res.path));
            void host.files.reveal(res.path);
          }
        } catch (err) {
          fail(err);
        }
      },
      save: async () => {
        try {
          report(str().saved(await host.files.saveProject(serializeSketch(state()), { name: "sketch", title: "Sketch" })));
        } catch (err) {
          fail(err);
        }
      },
      open: async () => {
        try {
          const file = await host.files.openProject();
          if (!file) return;
          commit(deserializeSketch(file.data));
          report(str().opened);
        } catch (err) {
          fail(err);
        }
      },
    };

    function Panel(props: AnnaPluginPanelProps) {
      const canvasSize = signal<AnnaPluginPanelSize>({ width: 0, height: 0 });
      const mathLayout = signal<PluginMathLayout | null>(null);
      let canvasRef: ViewRef | null = null;
      let drag: { id: string; moved: boolean } | null = null;
      let pendingAdd: { x: number; y: number } | null = null;

      // Re-typeset the area label when it changes (stale answers dropped).
      let mathSeq = 0;
      effect(() => {
        const tex = areaTex(state().points);
        const seq = ++mathSeq;
        if (!tex) {
          mathLayout.set(null);
          return;
        }
        void mathFor(tex).then((layout) => {
          if (seq === mathSeq) mathLayout.set(layout);
        });
      });

      const onPressDown = (e: { position: { x: number; y: number } }) => {
        canvasRef?.focus();
        engaged.set(true);
        const hit = hitTest(state(), canvasSize(), e.position);
        if (hit) {
          drag = { id: hit.id, moved: false };
          pendingAdd = null;
          if (state().selectedId !== hit.id) commit({ ...state(), selectedId: hit.id });
        } else {
          drag = null;
          pendingAdd = { ...e.position };
        }
      };
      const onMouseMove = (e: { position: { x: number; y: number }; pressedButton: string | null }) => {
        if (e.pressedButton !== "left") return;
        if (drag) {
          const w = snapPoint(sketchOptions(host.settings.values()), screenToWorld(state().view, canvasSize(), e.position));
          drag.moved = true;
          state.set(movePoint(state(), drag.id, w.x, w.y)); // live; committed on release
        } else if (pendingAdd && Math.hypot(e.position.x - pendingAdd.x, e.position.y - pendingAdd.y) > 4) {
          pendingAdd = null; // a drag on empty canvas is not a click
        }
      };
      const onPressUp = () => {
        if (drag?.moved) commit(state());
        drag = null;
      };
      // A click (no drag) on empty canvas adds a point; `onPress` also makes the canvas pressable
      // for assistive tech / `nsh test` and is cancelled by the platform when the pointer dragged.
      const onPress = (e: { position: { x: number; y: number } }) => {
        const at = pendingAdd ?? (hitTest(state(), canvasSize(), e.position) ? null : e.position);
        pendingAdd = null;
        if (!at) return;
        const w = snapPoint(sketchOptions(host.settings.values()), screenToWorld(state().view, canvasSize(), at));
        commit(addPoint(state(), w.x, w.y).state);
      };
      const onWheel = (e: { position: { x: number; y: number }; delta: { x: number; y: number }; deltaMode: "points" | "lines"; modifiers: { control: boolean } }) => {
        const unit = e.deltaMode === "lines" ? 16 : 1;
        if (e.modifiers.control) {
          commit(zoomAt(state(), canvasSize(), e.position, Math.exp(-e.delta.y * unit * 0.0025)), { contextChanged: false });
        } else {
          const s = state();
          commit({ ...s, view: { ...s.view, panX: s.view.panX - e.delta.x * unit, panY: s.view.panY - e.delta.y * unit } }, { contextChanged: false });
        }
      };
      // Keys reach the canvas two ways: natively while it holds the focus (`focusable` +
      // `captureKeys` + `onKeyDown`), and through window keymap bindings while the canvas is
      // engaged (pointer over it / pressed in it), since a plain view may not keep the focus on
      // every platform. Both feed `handleKey`, de-duplicated per key transition.
      const engaged = signal(false);
      let lastKey = { key: "", at: 0 };
      const handleKey = (key: string, shift: boolean) => {
        const now = Date.now();
        if (lastKey.key === key && now - lastKey.at < 40) return;
        lastKey = { key, at: now };
        onKey({ key, modifiers: { shift } });
      };
      effect(() => {
        if (!engaged()) return;
        const k = (name: string, shift = false) => () => handleKey(name, shift);
        return keymap.bind(
          {
            delete: k("Delete"),
            backspace: k("Backspace"),
            escape: k("Escape"),
            left: k("ArrowLeft"),
            right: k("ArrowRight"),
            up: k("ArrowUp"),
            down: k("ArrowDown"),
            "shift+left": k("ArrowLeft", true),
            "shift+right": k("ArrowRight", true),
            "shift+up": k("ArrowUp", true),
            "shift+down": k("ArrowDown", true),
          },
          { when: "notEditing" },
        );
      });
      const onKeyDown = (e: { key: string; modifiers: { shift: boolean } }) => handleKey(e.key, e.modifiers.shift);
      const onKey = (e: { key: string; modifiers: { shift: boolean } }) => {
        const s = state();
        const sel = s.points.find((p) => p.id === s.selectedId);
        if (e.key === "Escape") {
          if (s.selectedId) commit({ ...s, selectedId: null });
          return;
        }
        if (!sel) return;
        if (e.key === "Delete" || e.key === "Backspace") {
          commit(removePoints(s, [sel.id]));
          return;
        }
        const d = (e.modifiers.shift ? 1 : 0.1) * 1;
        const delta: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] };
        const mv = delta[e.key];
        if (mv) commit(movePoint(s, sel.id, sel.x + mv[0], sel.y + mv[1]));
      };

      return (
        <View testID="sketchpad-root" style={{ flex: 1, minHeight: 0, flexDirection: "column", backgroundColor: props.theme().colors.background }}>
          <View
            testID="sketchpad-toolbar"
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              height: 36,
              flexShrink: 0,
              borderBottomWidth: 1,
              borderBottomColor: props.theme().colors.border,
              backgroundColor: props.theme().colors.surface,
            }}
          >
            <Text testID="sketchpad-count" style={{ flex: 1, fontSize: host.theme.fontSize(11), color: props.theme().colors.textSecondary, numberOfLines: 1 }}>
              {str().points(state().points.length)}
            </Text>
            <ToolButton testID="sketchpad-open" label={str().open} theme={props.theme} onPress={() => void actions.open()} />
            <ToolButton testID="sketchpad-save" label={str().save} theme={props.theme} onPress={() => void actions.save()} />
            <ToolButton testID="sketchpad-copy-svg" label={str().copySvg} theme={props.theme} onPress={() => void actions.copySvg()} />
            <ToolButton testID="sketchpad-export-png" label={str().exportPng} theme={props.theme} onPress={() => void actions.exportPng()} />
            <ToolButton testID="sketchpad-clear" label={str().clear} theme={props.theme} disabled={state().points.length === 0} onPress={actions.clear} />
          </View>

          <Canvas
            testID="sketchpad-canvas"
            ref={(el) => {
              canvasRef = el;
            }}
            focusable
            captureKeys={CAPTURED_KEYS}
            accessibilityLabel="Sketch canvas"
            style={{ flex: 1, minHeight: 0, cursor: "crosshair" }}
            onLayout={(e) => canvasSize.set({ width: e.bounds.size.width, height: e.bounds.size.height })}
            onPressDown={onPressDown}
            onPressUp={onPressUp}
            onPress={onPress}
            onMouseMove={onMouseMove}
            onWheel={onWheel}
            onKeyDown={onKeyDown}
            onMouseEnter={() => engaged.set(true)}
            onMouseLeave={() => engaged.set(false)}
            draw={(cx, size) =>
              paint(cx, size, props.theme(), state(), { tex: areaTex(state().points), layout: mathLayout() }, host.theme.fontSize(12), sketchOptions(host.settings.values()))
            }
          />

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 10,
              height: 24,
              flexShrink: 0,
              borderTopWidth: 1,
              borderTopColor: props.theme().colors.border,
            }}
          >
            <Text testID="sketchpad-status" style={{ flex: 1, fontSize: host.theme.fontSize(10), color: props.theme().colors.textMuted, numberOfLines: 1 }}>
              {status() || str().hint}
            </Text>
            <Text testID="sketchpad-math-mode" style={{ fontSize: host.theme.fontSize(10), color: props.theme().colors.textMuted }}>
              {host.math.nativeAvailable() ? str().mathNative : str().mathFallback}
            </Text>
          </View>
        </View>
      );
    }

    return {
      Panel,
      serialize: () => serializeSketch(state()),
      restore: (data) => state.set(deserializeSketch(data)),
      unmount: () => {},
      getSidechatContext: () => {
        const s = state();
        return {
          title: "Sketch",
          summary: summarize(s),
          selection: selectionItems(s),
          state: serializeSketch(s),
          snapshot: { svg: sketchToSvg(s, exportSize(), svgColors(host.theme.tokens())) },
        };
      },
      applySidechatAction: (action) => {
        const s = state();
        const p = (action.payload ?? {}) as Record<string, unknown>;
        const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
        switch (action.kind) {
          case "add-point": {
            const x = n(p.x);
            const y = n(p.y);
            if (x === null || y === null) return { ok: false, message: "add-point needs numeric x, y" };
            const res = addPoint(s, x, y, typeof p.label === "string" ? p.label : undefined);
            commit(res.state);
            return { ok: true, changedIds: [res.point.id] };
          }
          case "move-point": {
            const id = action.targetIds?.[0];
            const x = n(p.x);
            const y = n(p.y);
            if (!id || x === null || y === null || !s.points.some((q) => q.id === id)) return { ok: false, message: "move-point needs targetIds[0] and x, y" };
            commit(movePoint(s, id, x, y));
            return { ok: true, changedIds: [id] };
          }
          case "delete": {
            const ids = (action.targetIds ?? []).filter((id) => s.points.some((q) => q.id === id));
            if (ids.length === 0) return { ok: false, message: "delete needs existing targetIds" };
            commit(removePoints(s, ids));
            return { ok: true, changedIds: ids };
          }
          case "clear":
            actions.clear();
            return { ok: true };
          default:
            return { ok: false, message: `unknown action '${action.kind}'` };
        }
      },
      onCommand: (cmd) => {
        if (cmd.name === "getState") return serializeSketch(state());
        if (cmd.name === "clear") {
          actions.clear();
          return { ok: true };
        }
        if (cmd.name === "addPoint") {
          const a = (cmd.args ?? {}) as Record<string, unknown>;
          if (typeof a.x !== "number" || typeof a.y !== "number") throw new Error("addPoint needs numeric x, y");
          const res = addPoint(state(), a.x, a.y, typeof a.label === "string" ? a.label : undefined);
          commit(res.state);
          return { id: res.point.id, label: res.point.label };
        }
        throw new Error(`unknown command '${cmd.name}'`);
      },
      getSnapshot: async () => {
        const size = exportSize();
        return { text: summarize(state()), svg: await buildSvg(size), width: size.width, height: size.height };
      },
    };
  },
});
