import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  evaluateRpcAccess,
  JSON_RPC_ERRORS,
  RPC_PERMISSION_MATRIX,
  RpcParamSchemas,
  type RpcMethodName,
} from "@anna/shared";
import { AnnaDaemon } from "../src/daemon.ts";

describe("T96 Wave 1 N-P0-3: rpc-router Operation-Level RBAC Permission Matrix", () => {
  test("T96.1 Exhaustiveness: every RPC method in RpcParamSchemas has an explicit RBAC policy", () => {
    const schemaMethods = Object.keys(RpcParamSchemas) as RpcMethodName[];
    const matrixMethods = Object.keys(RPC_PERMISSION_MATRIX) as RpcMethodName[];
    expect(matrixMethods.sort()).toEqual(schemaMethods.sort());
    for (const method of schemaMethods) {
      const policy = RPC_PERMISSION_MATRIX[method];
      expect(policy.scope.length).toBeGreaterThan(2);
      expect(policy.allowRoles.length).toBeGreaterThan(0);
    }
  });

  test("T96.2 Role matrix & fine-grained allowScopes/denyScopes (Wave 2 Bot tool gate ready)", () => {
    // local_owner can invoke localOnly host-critical RPCs
    expect(evaluateRpcAccess("system.shutdownAll", { role: "local_owner", source: "local_ws" }).allowed).toBe(true);
    expect(evaluateRpcAccess("fs.openPath", { role: "local_owner", source: "local_ws" }).allowed).toBe(true);

    // remote_admin can invoke admin RPCs, but NEVER localOnly RPCs (including project.approveAnnaYaml!)
    expect(evaluateRpcAccess("settings.update", { role: "remote_admin", source: "relay" }).allowed).toBe(true);
    expect(evaluateRpcAccess("project.approveAnnaYaml", { role: "remote_admin", source: "relay" }).allowed).toBe(false);
    expect(evaluateRpcAccess("project.approveAnnaYaml", { role: "local_owner", source: "local_ws" }).allowed).toBe(true);
    expect(evaluateRpcAccess("system.shutdownAll", { role: "remote_admin", source: "relay" }).allowed).toBe(false);
    expect(evaluateRpcAccess("fs.openPath", { role: "remote_admin", source: "relay" }).allowed).toBe(false);

    // remote_operator can operate & remote-control, but cannot perform host/remote admin
    expect(evaluateRpcAccess("chat.send", { role: "remote_operator", source: "relay" }).allowed).toBe(true);
    expect(evaluateRpcAccess("decision.resolve", { role: "remote_operator", source: "relay" }).allowed).toBe(true);
    expect(evaluateRpcAccess("remote.getConfig", { role: "remote_operator", source: "relay" }).allowed).toBe(true);
    expect(evaluateRpcAccess("settings.update", { role: "remote_operator", source: "relay" }).allowed).toBe(false);
    expect(evaluateRpcAccess("remote.revokeDevice", { role: "remote_operator", source: "relay" }).allowed).toBe(false);
    expect(evaluateRpcAccess("remote.setDeviceRole", { role: "remote_operator", source: "relay" }).allowed).toBe(false);
    expect(evaluateRpcAccess("project.approveAnnaYaml", { role: "remote_operator", source: "relay" }).allowed).toBe(false);

    // remote_viewer is strictly read-only
    expect(evaluateRpcAccess("system.hello", { role: "remote_viewer", source: "relay" }).allowed).toBe(true);
    expect(evaluateRpcAccess("memory.searchGlobal", { role: "remote_viewer", source: "relay" }).allowed).toBe(true);
    expect(evaluateRpcAccess("ports.list", { role: "remote_viewer", source: "relay" }).allowed).toBe(true);
    expect(evaluateRpcAccess("chat.send", { role: "remote_viewer", source: "relay" }).allowed).toBe(false);
    expect(evaluateRpcAccess("decision.resolve", { role: "remote_viewer", source: "relay" }).allowed).toBe(false);
    expect(evaluateRpcAccess("ports.kill", { role: "remote_viewer", source: "relay" }).allowed).toBe(false);

    // bot_worker allows safe Bot ops, denies host FS/admin/terminal, respects allowScopes & denyScopes
    expect(evaluateRpcAccess("chat.send", { role: "bot_worker", source: "bot" }).allowed).toBe(true);
    expect(evaluateRpcAccess("calendar.addEvent", { role: "bot_worker", source: "bot" }).allowed).toBe(true);
    expect(evaluateRpcAccess("fs.readFile", { role: "bot_worker", source: "bot" }).allowed).toBe(false);
    expect(evaluateRpcAccess("terminal.takeover", { role: "bot_worker", source: "bot" }).allowed).toBe(false);
    expect(
      evaluateRpcAccess("ports.kill", {
        role: "bot_worker",
        source: "bot",
        allowScopes: ["ports:*"],
      }).allowed,
    ).toBe(true);
    // Explicit denyScopes always wins over role AND allowScopes
    expect(
      evaluateRpcAccess("chat.send", {
        role: "bot_worker",
        source: "bot",
        allowScopes: ["*"],
        denyScopes: ["chat:*"],
      }).allowed,
    ).toBe(false);
    // Even allowScopes: ["*"] cannot bypass localOnly!
    expect(
      evaluateRpcAccess("system.shutdownAll", {
        role: "bot_worker",
        source: "bot",
        allowScopes: ["*"],
      }).allowed,
    ).toBe(false);

    // pairing_guest can ONLY call remote.exchangePairing
    expect(evaluateRpcAccess("remote.exchangePairing", { role: "pairing_guest", source: "relay" }).allowed).toBe(true);
    expect(evaluateRpcAccess("system.hello", { role: "pairing_guest", source: "relay" }).allowed).toBe(false);
  });

  test("T96.3 End-to-end RpcRouter & live WebSocket enforce RBAC and apply remote.setDeviceRole live", async () => {
    const dir = mkdtempSync(join(tmpdir(), "anna-t96-rbac-"));
    const daemon = new AnnaDaemon({
      annaHome: join(dir, "home"),
      host: "127.0.0.1",
      port: 0,
    });
    const info = await daemon.start();
    try {
      // 1. rbac.getMatrix returns full policy matrix
      const matrixRes = await daemon.rpcRouter.dispatchRaw(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "rbac.getMatrix", params: {} }),
        { clientId: "local-1", principal: { role: "local_owner", source: "local_ws" } },
      );
      expect("result" in matrixRes).toBe(true);
      if ("result" in matrixRes) {
        const res = matrixRes.result as { roles: string[]; matrix: Record<string, unknown> };
        expect(res.roles).toContain("bot_worker");
        expect(res.matrix["system.shutdownAll"]).toBeDefined();
      }

      // 2a. Personal owner pairing defaults to `remote_admin` (zero regression for owner mobile controller)
      const ownerPairing = daemon.remoteService.createPairing({});
      const ownerExchanged = daemon.remoteService.exchangePairing({
        pairingCode: ownerPairing.pairingCode,
        deviceName: "Owner Phone",
        deviceType: "mobile",
      });
      expect(ownerExchanged.device.role).toBe("remote_admin");

      // 2b. Restricted pairing with explicit `defaultRole: "remote_operator"`
      const pairing = daemon.remoteService.createPairing({ defaultRole: "remote_operator" });
      const exchanged = daemon.remoteService.exchangePairing({
        pairingCode: pairing.pairingCode,
        deviceName: "Test Phone",
        deviceType: "mobile",
      });
      expect(exchanged.device.role).toBe("remote_operator");

      // Connect via real WebSocket using the paired device token
      const ws = new WebSocket(`ws://127.0.0.1:${info.port}/ws?token=${encodeURIComponent(exchanged.deviceToken)}`);
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = (e) => reject(e);
      });

      const callWs = (id: number, method: string, params: Record<string, unknown> = {}) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`RPC ${method} timeout`)), 3000);
          const onMsg = (ev: MessageEvent) => {
            const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
            if (parsed.id === id) {
              clearTimeout(timer);
              ws.removeEventListener("message", onMsg);
              resolve(parsed);
            }
          };
          ws.addEventListener("message", onMsg);
          ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
        });

      try {
        // As remote_operator: allowed to read system.status and write memory.addGlobal
        const statusOk = await callWs(10, "system.status");
        expect("result" in statusOk).toBe(true);

        const memWriteOk = await callWs(11, "memory.addGlobal", {
          category: "fact",
          content: "remote_operator can add memory",
        });
        expect("result" in memWriteOk).toBe(true);

        // As remote_operator: FORBIDDEN on admin RPC `remote.setDeviceRole` & `system.shutdownAll`
        const roleForbidden = await callWs(12, "remote.setDeviceRole", {
          deviceId: exchanged.device.id,
          role: "remote_admin",
        });
        expect("error" in roleForbidden).toBe(true);
        expect((roleForbidden.error as { code: number }).code).toBe(JSON_RPC_ERRORS.FORBIDDEN);

        const shutdownForbidden = await callWs(13, "system.shutdownAll");
        expect("error" in shutdownForbidden).toBe(true);
        expect((shutdownForbidden.error as { code: number }).code).toBe(JSON_RPC_ERRORS.FORBIDDEN);

        // Local owner hot-downgrades this device to `remote_viewer` -> takes effect immediately on live WS!
        const downgrade = await daemon.rpcRouter.dispatchRaw(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 20,
            method: "remote.setDeviceRole",
            params: { deviceId: exchanged.device.id, role: "remote_viewer" },
          }),
          { clientId: "local-1", principal: { role: "local_owner", source: "local_ws" } },
        );
        expect("result" in downgrade).toBe(true);

        // Now memory.addGlobal is immediately FORBIDDEN on the SAME live WS connection!
        const memWriteNowBlocked = await callWs(14, "memory.addGlobal", {
          category: "fact",
          content: "viewer cannot write memory",
        });
        expect("error" in memWriteNowBlocked).toBe(true);
        expect((memWriteNowBlocked.error as { code: number }).code).toBe(JSON_RPC_ERRORS.FORBIDDEN);

        // Read RPCs remain allowed as remote_viewer
        const readStillOk = await callWs(15, "memory.getGlobal");
        expect("result" in readStillOk).toBe(true);
      } finally {
        ws.close();
      }
    } finally {
      await daemon.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
