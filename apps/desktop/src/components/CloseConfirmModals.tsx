import { Text, View } from "nsh";
import type { CloseWindowAction, LocaleId } from "../../../../packages/shared/src/domain";
import { t } from "../i18n";
import { floatingSurfaceStyle, FONT_SANS, fs, lh, type NordPalette } from "../theme/nord";

export type MainWindowCloseOutcome =
  | "hide_to_tray"
  | "full_quit_direct"
  | "prompt_active_tasks";

/**
 * Pure decision matrix for main window close requests (`×` / `Alt+F4` / taskbar close):
 * - `minimize_to_tray` (default): always hide to tray regardless of running task count.
 * - `close_directly` + 0 active tasks: immediately execute 3-tier full shutdown (no popup).
 * - `close_directly` + >0 active tasks: show compact 3-choice confirmation modal protecting active CLI work.
 */
export function resolveMainWindowCloseDecision(
  action: CloseWindowAction,
  activeTaskCount: number,
): MainWindowCloseOutcome {
  if (action === "minimize_to_tray") return "hide_to_tray";
  if (activeTaskCount <= 0) return "full_quit_direct";
  return "prompt_active_tasks";
}

export interface CloseActiveTasksModalProps {
  open: () => boolean;
  taskLabels: () => string[];
  shuttingDown: () => boolean;
  locale: () => LocaleId;
  palette: () => NordPalette;
  onExitUiOnly: () => void;
  onMinimizeToTray: () => void;
  onFullQuit: () => void;
  onCancel: () => void;
}

export function CloseActiveTasksModal(props: CloseActiveTasksModalProps) {
  return (
    <If when={props.open()}>
      <View
        testID="close-active-tasks-modal"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: props.palette().bgBackdrop,
          alignItems: "center",
          justifyContent: "center",
          padding: 20,
        }}
      >
        <View
          style={{
            width: 440,
            maxWidth: "100%",
            ...floatingSurfaceStyle(props.palette(), "modal"),
            borderRadius: props.palette().radius.lg,
            padding: 20,
            gap: 14,
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(15),
              lineHeight: lh(15, 22),
              fontWeight: "700",
              color: props.palette().textPrimary,
            }}
          >
            {t(props.locale(), "closeModal.activeTitle", {
              count: props.taskLabels().length,
            })}
          </Text>

          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              lineHeight: lh(12, 18),
              color: props.palette().textSecondary,
            }}
          >
            {props.shuttingDown()
              ? t(props.locale(), "closeModal.shuttingDown")
              : t(props.locale(), "closeModal.activeBody", {
                  names: props.taskLabels().slice(0, 6).join(" · "),
                })}
          </Text>

          <View style={{ flexDirection: "column", gap: 8, marginTop: 4 }}>
            <View
              role="button"
              testID="close-modal-exit-ui-only"
              onPress={() => {
                if (!props.shuttingDown()) props.onExitUiOnly();
              }}
              hoverStyle={{ opacity: 0.9 }}
              style={{
                paddingVertical: 9,
                paddingHorizontal: 14,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().accent,
                alignItems: "center",
                cursor: "pointer",
                opacity: props.shuttingDown() ? 0.5 : 1,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "600",
                  color: props.palette().accentFg,
                }}
              >
                {t(props.locale(), "closeModal.exitUiOnly")}
              </Text>
            </View>

            <View
              role="button"
              testID="close-modal-minimize-tray"
              onPress={() => {
                if (!props.shuttingDown()) props.onMinimizeToTray();
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                paddingVertical: 8,
                paddingHorizontal: 14,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgElevated,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                alignItems: "center",
                cursor: "pointer",
                opacity: props.shuttingDown() ? 0.5 : 1,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "500",
                  color: props.palette().textPrimary,
                }}
              >
                {t(props.locale(), "closeModal.minimizeToTray")}
              </Text>
            </View>

            <View style={{ flexDirection: "row", gap: 8, marginTop: 2 }}>
              <View
                role="button"
                testID="close-modal-full-quit"
                onPress={() => {
                  if (!props.shuttingDown()) props.onFullQuit();
                }}
                hoverStyle={{ opacity: 0.9 }}
                style={{
                  flex: 1,
                  paddingVertical: 8,
                  paddingHorizontal: 12,
                  borderRadius: props.palette().radius.md,
                  backgroundColor: props.palette().redTint,
                  borderWidth: 1,
                  borderColor: props.palette().red,
                  alignItems: "center",
                  cursor: "pointer",
                  opacity: props.shuttingDown() ? 0.5 : 1,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    fontWeight: "600",
                    color: props.palette().redText,
                  }}
                >
                  {t(props.locale(), "closeModal.fullQuit")}
                </Text>
              </View>

              <View
                role="button"
                testID="close-modal-cancel"
                onPress={() => {
                  if (!props.shuttingDown()) props.onCancel();
                }}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  paddingVertical: 8,
                  paddingHorizontal: 14,
                  borderRadius: props.palette().radius.md,
                  backgroundColor: props.palette().bgElevated,
                  alignItems: "center",
                  cursor: "pointer",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    fontWeight: "500",
                    color: props.palette().textSecondary,
                  }}
                >
                  {t(props.locale(), "closeModal.cancel")}
                </Text>
              </View>
            </View>
          </View>
        </View>
      </View>
    </If>
  );
}

export interface FullQuitConfirmModalProps {
  open: () => boolean;
  taskLabels: () => string[];
  shuttingDown: () => boolean;
  locale: () => LocaleId;
  palette: () => NordPalette;
  onConfirm: () => void;
  onCancel: () => void;
}

export function FullQuitConfirmModal(props: FullQuitConfirmModalProps) {
  return (
    <If when={props.open()}>
      <View
        testID="full-quit-confirm-modal"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: props.palette().bgBackdrop,
          alignItems: "center",
          justifyContent: "center",
          padding: 20,
        }}
      >
        <View
          style={{
            width: 420,
            maxWidth: "100%",
            ...floatingSurfaceStyle(props.palette(), "modal"),
            borderRadius: props.palette().radius.lg,
            padding: 20,
            gap: 14,
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(15),
              lineHeight: lh(15, 22),
              fontWeight: "700",
              color: props.palette().textPrimary,
            }}
          >
            {t(props.locale(), "closeModal.fullQuitTitle")}
          </Text>

          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              lineHeight: lh(12, 18),
              color: props.palette().textSecondary,
            }}
          >
            {props.shuttingDown()
              ? t(props.locale(), "closeModal.shuttingDown")
              : t(props.locale(), "closeModal.fullQuitBody", {
                  count: props.taskLabels().length,
                  names: props.taskLabels().slice(0, 6).join(" · "),
                })}
          </Text>

          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
            <View
              role="button"
              testID="full-quit-modal-cancel"
              onPress={() => {
                if (!props.shuttingDown()) props.onCancel();
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                paddingVertical: 8,
                paddingHorizontal: 14,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgElevated,
                alignItems: "center",
                cursor: "pointer",
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "500",
                  color: props.palette().textSecondary,
                }}
              >
                {t(props.locale(), "closeModal.cancel")}
              </Text>
            </View>

            <View
              role="button"
              testID="full-quit-modal-confirm"
              onPress={() => {
                if (!props.shuttingDown()) props.onConfirm();
              }}
              hoverStyle={{ opacity: 0.9 }}
              style={{
                paddingVertical: 8,
                paddingHorizontal: 16,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().red,
                alignItems: "center",
                cursor: "pointer",
                opacity: props.shuttingDown() ? 0.5 : 1,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "600",
                  color: props.palette().mode === "dark" ? "#18181B" : "#FFFFFF",
                }}
              >
                {t(props.locale(), "closeModal.fullQuitConfirm")}
              </Text>
            </View>
          </View>
        </View>
      </View>
    </If>
  );
}
