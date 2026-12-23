import { expect, open, test } from "nsh/test";
import {
  ANNA_RELAY_AI_DEPLOY_PROMPT,
  ANNA_RELAY_WORKER_JS,
  ANNA_RELAY_WRANGLER_TOML,
} from "../client/relayDeployTemplates";

test("Settings -> Remote tab hides LAN IP noise and configures pure-relay host settings", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-remote");

  expect(app.layout("id:settings-remote-panel")).not.toBeNull();
  expect(app.layout("id:remote-card-host")).not.toBeNull();
  expect(app.layout("id:remote-card-pairing")).not.toBeNull();
  expect(app.layout("id:remote-card-devices")).not.toBeNull();
  expect(app.layout("id:remote-card-peers")).not.toBeNull();

  // Pure-relay: NO LAN IP guess list, NO LAN toggle, NO static tokenPreview
  expect(app.layout("id:remote-lan-url-0")).toBeNull();
  expect(app.layout("id:remote-lan-toggle")).toBeNull();
  expect(app.texts().join("\n")).not.toContain("192.168.1.42/m");
  expect(app.texts().join("\n")).not.toContain("tok_9f2a");

  // Relay status pill & E2EE badge visible
  expect(app.layout("id:remote-relay-status-pill")).not.toBeNull();
  expect(app.layout("id:remote-e2ee-badge")).not.toBeNull();
  expect(app.texts()).toContain("已连接");

  // Edit & save host name (app.type appends to existing value)
  await app.type("id:remote-host-name-input", "-VILLA");
  await app.press("id:remote-host-name-save-btn");
  expect(app.value("id:remote-host-name-input")).toBe("ANNA-WORKSTATION-VILLA");
  expect(app.texts()).toContain("已保存");

  // Update Relay URL & optional secret -> stays connected in demo mode
  await app.type("id:remote-relay-url-input", "/v2");
  await app.type("id:remote-relay-secret-input", "top-secret-key");
  await app.press("id:remote-relay-save-btn");
  expect(app.texts()).toContain("已连接");
});

test("Settings -> Remote tab generates temporary QR and 6-digit code with countdown", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-remote");

  await app.press("id:remote-generate-pairing-btn");

  expect(app.layout("id:remote-pairing-active-box")).not.toBeNull();
  expect(app.layout("id:remote-pairing-qr-image")).not.toBeNull();

  const allTexts = app.texts();
  const codeDisplay = allTexts.find((s) => /^\d{3}\s\d{3}$/.test(s.trim())) ?? "";
  expect(codeDisplay.replace(/\s+/g, "")).toMatch(/^\d{6}$/);
  expect(allTexts.join("\n")).toContain("剩余");

  // No static permanent URL exposed in pairing box
  expect(app.layout("id:remote-pairing-url")).toBeNull();
  expect(app.layout("id:remote-copy-link-btn")).toBeNull();

  await app.press("id:remote-copy-code-btn");
  await app.press("id:remote-refresh-pairing-btn");
  expect(app.layout("id:remote-pairing-qr-image")).not.toBeNull();

  // Clear Relay URL -> switches to LAN direct mode and still allows generating pairing code & QR without relay
  await app.clear("id:remote-relay-url-input");
  await app.press("id:remote-relay-save-btn");
  expect(app.texts().join("\n")).toContain("局域网直连模式");
  await app.press("id:remote-generate-pairing-btn");
  expect(app.layout("id:remote-pairing-active-box")).not.toBeNull();
  expect(app.layout("id:remote-pairing-qr-image")).not.toBeNull();
});

test("Settings -> Remote tab manages paired devices and cross-machine peers end-to-end", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-remote");

  // 1. Paired device starts collapsed -> expand -> revoke demo paired device
  expect(app.layout("id:remote-device-row-dev_demo_iphone")).not.toBeNull();
  expect(app.layout("id:remote-device-body-dev_demo_iphone")).toBeNull();
  await app.press("id:remote-device-header-dev_demo_iphone");
  expect(app.layout("id:remote-device-body-dev_demo_iphone")).not.toBeNull();
  await app.press("id:remote-device-revoke-dev_demo_iphone");
  expect(app.layout("id:remote-devices-empty")).not.toBeNull();

  // 2. Remote peer starts collapsed -> expand -> inspect snapshot & send cross-machine message
  expect(app.layout("id:remote-peer-row-peer_demo_studio")).not.toBeNull();
  expect(app.layout("id:remote-peer-body-peer_demo_studio")).toBeNull();
  await app.press("id:remote-peer-header-peer_demo_studio");
  expect(app.layout("id:remote-peer-body-peer_demo_studio")).not.toBeNull();
  await app.press("id:remote-peer-snapshot-btn-peer_demo_studio");
  expect(app.layout("id:remote-peer-snapshot-panel-peer_demo_studio")).not.toBeNull();

  await app.type("id:remote-peer-msg-input-peer_demo_studio", "ping status");
  await app.press("id:remote-peer-send-btn-peer_demo_studio");
  expect(app.texts()).toContain("已送达远端 ANNA");

  // 3. Add a new remote peer via pairing code
  await app.press("id:remote-peer-add-toggle-btn");
  expect(app.layout("id:remote-peer-add-form")).not.toBeNull();
  await app.press("id:remote-peer-mode-lan");
  await app.type("id:remote-peer-hostname-input", "Linux-Build-Box");
  await app.type("id:remote-peer-lan-url-input", "http://192.168.1.99:48219");
  await app.type("id:remote-peer-code-input", "739201");
  await app.press("id:remote-peer-submit-btn");

  // Form closes after adding and new peer appears
  expect(app.layout("id:remote-peer-add-form")).toBeNull();
  expect(app.texts()).toContain("Linux-Build-Box");

  // 4. Remove the original demo peer
  await app.press("id:remote-peer-remove-btn-peer_demo_studio");
  expect(app.layout("id:remote-peer-row-peer_demo_studio")).toBeNull();
});

test("Settings -> Remote tab shows hostId/clientId/transport, manages multi-relay priority & pin, and toggles self-hosted deploy guide", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-remote");

  // 1. Persistent hostId, device transport badge on collapsed header, and clientId in expanded body
  expect(app.layout("id:remote-host-id-value")).not.toBeNull();
  expect(app.texts()).toContain("host_demo_local_01");
  expect(app.layout("id:remote-device-transport-dev_demo_iphone")).not.toBeNull();
  expect(app.texts()).toContain("局域网");
  await app.press("id:remote-device-expand-dev_demo_iphone");
  expect(app.texts().some((t) => t.includes("devid_demo_iphone_01"))).toBe(true);

  // 2. Multi-relay management: add backup relay, pin it, switch back to auto
  await app.type("id:remote-relay-url-input", "https://relay-backup.anna.demo");
  await app.press("id:remote-relay-add-btn");
  expect(app.layout("id:remote-relay-item-0")).not.toBeNull();
  expect(app.layout("id:remote-relay-item-1")).not.toBeNull();
  expect(app.texts()).toContain("https://relay-backup.anna.demo");

  await app.press("id:remote-relay-pin-1");
  expect(app.layout("id:remote-relay-pinned-badge-1")).not.toBeNull();
  expect(app.layout("id:remote-relay-auto-btn")).not.toBeNull();

  await app.press("id:remote-relay-auto-btn");
  expect(app.layout("id:remote-relay-auto-btn")).toBeNull();

  // 3. Collapsible self-hosted deploy guide is collapsed by default, expands on click
  expect(app.layout("id:remote-relay-guide-toggle")).not.toBeNull();
  expect(app.layout("id:remote-relay-guide-body")).toBeNull();

  await app.press("id:remote-relay-guide-toggle");
  expect(app.layout("id:remote-relay-guide-body")).not.toBeNull();
  expect(app.layout("id:remote-relay-copy-worker-btn")).not.toBeNull();
  expect(app.layout("id:remote-relay-copy-wrangler-btn")).not.toBeNull();
  expect(app.layout("id:remote-relay-copy-prompt-btn")).not.toBeNull();
  expect(app.layout("id:remote-relay-ai-prompt-preview")).not.toBeNull();

  await app.press("id:remote-relay-copy-worker-btn");
  await app.press("id:remote-relay-copy-wrangler-btn");
  await app.press("id:remote-relay-copy-prompt-btn");

  // Validate bundled standalone templates cover full relay protocol
  for (const token of [
    "/health",
    "/ws/host",
    "/ws/client",
    "/api/pair/exchange",
    "/api/pair/offer/",
    "RELAY_SECRET",
    "RelayRoom",
    "PairingRegistry",
  ]) {
    expect(ANNA_RELAY_WORKER_JS).toContain(token);
  }
  expect(ANNA_RELAY_WRANGLER_TOML).toContain('main = "anna-relay-worker.js"');
  expect(ANNA_RELAY_WRANGLER_TOML).toContain('new_sqlite_classes = ["RelayRoom", "PairingRegistry"]');
  expect(ANNA_RELAY_AI_DEPLOY_PROMPT).toContain("anna-relay-worker.js");
  expect(ANNA_RELAY_AI_DEPLOY_PROMPT).toContain("custom_domain");
});
