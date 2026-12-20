/**
 * Wave 3 O-P1-3: Global `Ctrl+K` Command Palette Modal.
 *
 * Guardrails:
 * - Reuses `packages/shared/src/command-palette.ts` + `zh-pinyin.ts` (zero duplicate search logic).
 * - Mounted lazily ONLY when open (0 hidden nodes when closed).
 * - Zero `PushLayer` (`borderRadius` + `overflow: "hidden"`), zero JS `rAF`, Solar icons only.
 */
import { computed, effect, keymap, Scroll, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import {
  searchCommandPalette,
  type CommandPaletteItem,
  type CommandPaletteMatch,
} from "../../../../packages/shared/src/command-palette";
import type { AnnaStore } from "../client/annaClient";
import { glideScroll } from "../theme/glideScroll";
import { FONT_MONO, FONT_SANS, fs, type NordPalette } from "../theme/nord";
import { SolarIcon, type SolarIconName } from "./Icons";

export interface CommandPaletteModalProps {
  store: AnnaStore;
  palette: () => NordPalette;
  onClose: () => void;
  onTriggerAction?: (actionId: string) => void;
}

function kindIcon(kind: CommandPaletteItem["kind"]): SolarIconName {
  switch (kind) {
    case "project":
      return "folder";
    case "worker":
      return "terminal";
    case "card":
      return "briefing";
    case "file":
      return "file-code";
    case "action":
      return "bolt";
  }
}

export function CommandPaletteModal(props: CommandPaletteModalProps) {
  const { store } = props;
  const query = signal("");
  const selectedIndex = signal(0);
  const feedback = signal<string | null>(null);

  const allItems = computed<CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [];

    // 1. Projects
    for (const p of store.projects()) {
      items.push({
        id: `proj:${p.id}`,
        kind: "project",
        title: p.name,
        subtitle: p.path,
        badge: "项目",
        projectId: p.id,
        keywords: [p.path],
      });
      // 2. Active Workers
      for (const ag of p.agents) {
        items.push({
          id: `worker:${ag.id}`,
          kind: "worker",
          title: `${ag.code} · ${ag.taskTitle}`,
          subtitle: `${p.name} · ${ag.status}`,
          badge: "Worker",
          projectId: p.id,
          subAgentId: ag.id,
          keywords: [ag.code, ag.branch, p.name],
        });
      }
    }

    // 3. Historical & Active C-xxx Task Cards
    for (const card of store.taskCards()) {
      items.push({
        id: `card:${card.id}`,
        kind: "card",
        title: `${card.code} · ${card.title}`,
        subtitle: card.goalSummary || card.status,
        badge: card.code,
        cardCode: card.code,
        projectId: card.projectId,
        subAgentId: card.subAgentId ?? undefined,
        keywords: [card.code, card.status],
      });
    }

    // 4. Quick Actions
    items.push(
      {
        id: "act:settings",
        kind: "action",
        title: "打开设置 (Settings)",
        subtitle: "模型、编排、Bot 预设与诊断",
        badge: "动作",
        actionId: "open_settings",
        keywords: ["shezhi", "settings", "config"],
      },
      {
        id: "act:diagnostics",
        kind: "action",
        title: "导出脱敏诊断包 (Doctor Bundle)",
        subtitle: "导出脱敏日志、内存 Priv 与事件循环卡顿采样",
        badge: "动作",
        actionId: "export_diagnostics",
        keywords: ["zhenduan", "doctor", "bundle", "diagnostics"],
      },
      {
        id: "act:new_project",
        kind: "action",
        title: "新建托管项目 (New Project)",
        subtitle: "添加本地 Git 仓库到 ANNA",
        badge: "动作",
        actionId: "new_project",
        keywords: ["xinjian", "project", "new"],
      },
    );

    return items;
  });

  const results = computed<CommandPaletteMatch[]>(() =>
    searchCommandPalette(allItems(), query(), 18),
  );

  // Reset / clamp highlight index when query or result list changes
  effect(() => {
    const len = results().length;
    const cur = untracked(selectedIndex);
    if (len === 0) {
      if (cur !== 0) selectedIndex.set(0);
    } else if (cur >= len) {
      selectedIndex.set(len - 1);
    }
  });

  const moveSelection = (delta: -1 | 1) => {
    const len = untracked(results).length;
    if (len <= 0) return;
    const cur = untracked(selectedIndex);
    selectedIndex.set((cur + delta + len) % len);
  };

  const triggerSelected = () => {
    const list = untracked(results);
    if (list.length === 0) return;
    const idx = Math.max(0, Math.min(list.length - 1, untracked(selectedIndex)));
    const target = list[idx];
    if (target) void selectItem(target.item);
  };

  // Scoped keyboard navigation active ONLY while CommandPaletteModal is mounted
  effect(() => {
    try {
      return keymap.bind(
        {
          escape: () => props.onClose(),
          up: () => moveSelection(-1),
          down: () => moveSelection(1),
          enter: () => triggerSelected(),
        },
        { when: "always", scope: "app" },
      );
    } catch {
      return undefined;
    }
  });

  const selectItem = async (item: CommandPaletteItem) => {
    if (item.kind === "project" && item.projectId) {
      store.selectProjectWorkspace(item.projectId);
      props.onClose();
      return;
    }
    if (item.kind === "worker" && item.projectId && item.subAgentId) {
      store.selectProjectWorkspace(item.projectId);
      store.selectSubAgent(item.projectId, item.subAgentId);
      props.onClose();
      return;
    }
    if (item.kind === "card" && item.projectId) {
      store.selectProjectWorkspace(item.projectId);
      store.rightPaneOpen.set(true);
      store.rightView.set({ kind: "overview" });
      props.onClose();
      return;
    }
    if (item.kind === "action" && item.actionId) {
      if (item.actionId === "open_settings") {
        store.rightPaneOpen.set(true);
        store.rightView.set({ kind: "settings" });
        props.onClose();
        return;
      }
      if (item.actionId === "export_diagnostics") {
        const res = await store.exportDiagnosticsBundle();
        if (res.ok && res.result) {
          feedback.set(`已导出脱敏诊断包：${res.result.bundlePath}`);
        } else {
          feedback.set(`导出失败：${res.error ?? "unknown"}`);
        }
        return;
      }
      props.onTriggerAction?.(item.actionId);
      props.onClose();
    }
  };

  return (
    <View
      testID="command-palette-backdrop"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: "rgba(15, 18, 25, 0.52)",
        alignItems: "center",
        paddingTop: 72,
      }}
    >
      <View
        testID="command-palette-card"
        style={{
          width: 560,
          maxHeight: 520,
          flexDirection: "column",
          gap: 8,
          padding: 12,
          borderRadius: props.palette().radius.lg,
          borderWidth: 1,
          borderColor: props.palette().lineSubtle,
          backgroundColor: props.palette().bgElevated,
          boxShadow: props.palette().shadowCard,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <SolarIcon name="bolt" size={14} color={props.palette().accent} />
          <View style={{ flexGrow: 1 }}>
            <Input
              testID="command-palette-input"
              autoFocus
              value={query()}
              onChange={(e) => {
                query.set(e.value);
                selectedIndex.set(0);
              }}
              onSubmit={() => triggerSelected()}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  moveSelection(1);
                } else if (e.key === "ArrowUp") {
                  moveSelection(-1);
                } else if (e.key === "Escape") {
                  props.onClose();
                }
              }}
              placeholder="搜索项目、Worker、C-xxx 轮次卡、拼音首字母或快捷动作…"
            />
          </View>
          <View
            role="button"
            testID="command-palette-close"
            onPress={() => props.onClose()}
            style={{ padding: 4, cursor: "pointer" }}
          >
            <SolarIcon name="close" size={13} color={props.palette().textMuted} />
          </View>
        </View>

        <If when={feedback() !== null}>
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().accent }}>
            {feedback() ?? ""}
          </Text>
        </If>

        <Scroll
          {...glideScroll()}
          testID="command-palette-scroll"
          style={{ maxHeight: 420 }}
          contentStyle={{ flexDirection: "column", gap: 4 }}
        >
          <Each of={results()} key={(m: CommandPaletteMatch) => m.item.id}>
            {(matchAcc: () => CommandPaletteMatch, idxAcc: () => number) => {
              const isSelected = () => idxAcc() === selectedIndex();
              return (
                <View
                  role="button"
                  testID={`command-palette-item-${idxAcc()}`}
                  accessibilityState={{ selected: isSelected() }}
                  onMouseEnter={() => selectedIndex.set(idxAcc())}
                  onPress={() => void selectItem(matchAcc().item)}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: isSelected() ? props.palette().bgActive : "transparent",
                    cursor: "pointer",
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
                    <SolarIcon
                      name={kindIcon(matchAcc().item.kind)}
                      size={13}
                      color={isSelected() ? props.palette().accentText : props.palette().textSecondary}
                    />
                    <View style={{ flexDirection: "column", gap: 1, flexShrink: 1 }}>
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          fontWeight: isSelected() ? "600" : "400",
                          color: props.palette().textPrimary,
                          numberOfLines: 1,
                        }}
                      >
                        {matchAcc().item.title}
                      </Text>
                      <If when={Boolean(matchAcc().item.subtitle)}>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textMuted, numberOfLines: 1 }}>
                          {matchAcc().item.subtitle ?? ""}
                        </Text>
                      </If>
                    </View>
                  </View>
                  <If when={Boolean(matchAcc().item.badge)}>
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textMuted, flexShrink: 0 }}>
                      {matchAcc().item.badge ?? ""}
                    </Text>
                  </If>
                </View>
              );
            }}
          </Each>
        </Scroll>
      </View>
    </View>
  );
}
