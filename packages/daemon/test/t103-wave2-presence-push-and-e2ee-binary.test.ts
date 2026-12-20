import { describe, expect, test } from "bun:test";
import {
  decryptE2eeBinaryFrame,
  deriveE2eeSessionKey,
  encryptE2eeBinaryFrame,
  encryptE2eePayload,
  generateE2eeKeyPair,
  generateE2eeSalt,
  isE2eeBinaryFrame,
  negotiateE2eeBinaryMode,
} from "@anna/shared";
import { PRESENCE_ACTIVE_THRESHOLD_MS, PresenceRouter } from "../src/remote/presence-router.ts";

describe("Wave 2 O-P1-1: Multi-Client Presence Routing, Offline Push & E2EE Binary Frames", () => {
  test("3-tier attention routing: focus suppression -> most recent active -> offline push + token auto-revocation", async () => {
    let nowMs = 1_000_000;
    const delivered: Array<{ deviceId: string; title: string }> = [];
    const router = new PresenceRouter({
      activeThresholdMs: PRESENCE_ACTIVE_THRESHOLD_MS,
      now: () => nowMs,
      pushAdapter: async (target, payload) => {
        if (target.endpointOrToken.includes("expired")) {
          return { ok: false, invalidToken: true, error: "410 Gone" };
        }
        delivered.push({ deviceId: target.deviceId, title: payload.title });
        return { ok: true };
      },
    });

    router.registerPushToken({
      deviceId: "phone-active",
      platform: "fcm",
      endpointOrToken: "fcm_valid_token_001",
    });
    router.registerPushToken({
      deviceId: "phone-stale",
      platform: "webpush",
      endpointOrToken: "https://push.example/expired/999",
    });

    // Desktop visible and focused on sub_agent:sa_1 -> Tier 1 Focus Suppression
    router.updatePresence({
      clientId: "desktop-1",
      deviceId: "win-host",
      deviceType: "desktop",
      appVisible: true,
      focusedScope: "sub_agent:sa_1",
      lastActivityAtMs: nowMs - 2_000,
    });
    router.updatePresence({
      clientId: "mobile-1",
      deviceId: "phone-active",
      deviceType: "mobile",
      appVisible: true,
      focusedScope: "anna:global",
      lastActivityAtMs: nowMs - 1_000,
    });

    const suppressed = router.decideAttentionRoute({
      kind: "worker_review",
      eventScope: "sub_agent:sa_1",
    });
    expect(suppressed.action).toBe("suppress");
    expect(suppressed.targetClientId).toBe("desktop-1");

    // Event on a different scope -> Tier 2 routes ONLY to the single most recently active visible client (mobile-1)
    const routedToActive = router.decideAttentionRoute({
      kind: "decision_required",
      eventScope: "sub_agent:sa_2",
    });
    expect(routedToActive.action).toBe("notify_client");
    expect(routedToActive.targetClientId).toBe("mobile-1");

    // Both clients become hidden / away -> Tier 3 Offline Push + invalid token auto-revocation
    router.updatePresence({
      clientId: "desktop-1",
      appVisible: false,
      focusedScope: null,
    });
    nowMs += PRESENCE_ACTIVE_THRESHOLD_MS + 5_000;

    const pushRes = await router.routeAndDispatch({
      kind: "decision_required",
      title: "需要确认 anna.yaml",
      body: "项目首次检测到 anna.yaml，请确认是否执行",
      scope: "project:proj_1",
    });
    expect(pushRes.decision.action).toBe("offline_push");
    expect(pushRes.pushedCount).toBe(1);
    expect(pushRes.revokedTokens).toEqual(["https://push.example/expired/999"]);
    expect(delivered.length).toBe(1);
    expect(delivered[0]!.deviceId).toBe("phone-active");
    // Expired token was automatically revoked from registry
    expect(router.getStatus().pushTokens.length).toBe(1);
  });

  test("E2EE optional binary ciphertext frame negotiation, wire savings & AES-GCM tamper resistance", async () => {
    // Legacy client hello omits binaryCiphertext -> falls back to JSON envelope seamlessly
    expect(
      negotiateE2eeBinaryMode({
        __anna_e2ee_handshake__: "client_hello",
        alg: "x25519-aes256gcm",
        clientPubKey: "abc",
        salt: "def",
      }),
    ).toBe(false);

    // Modern client advertises binaryCiphertext: true -> negotiates binary mode
    expect(
      negotiateE2eeBinaryMode({
        __anna_e2ee_handshake__: "client_hello",
        alg: "x25519-aes256gcm",
        clientPubKey: "abc",
        salt: "def",
        binaryCiphertext: true,
      }),
    ).toBe(true);

    const hostKp = await generateE2eeKeyPair();
    const clientKp = await generateE2eeKeyPair();
    const salt = generateE2eeSalt();
    const hostKey = await deriveE2eeSessionKey(hostKp.privateKey, clientKp.publicKey, salt, "host-1");
    const clientKey = await deriveE2eeSessionKey(clientKp.privateKey, hostKp.publicKey, salt, "host-1");

    const largeDiffPayload = JSON.stringify({
      diff: "+export const wave2 = true;\n".repeat(400),
    });

    const jsonEnvelope = await encryptE2eePayload(hostKey, largeDiffPayload, 7);
    const jsonBytes = Buffer.byteLength(JSON.stringify(jsonEnvelope), "utf8");

    const binFrame = await encryptE2eeBinaryFrame(hostKey, largeDiffPayload, 7);
    expect(isE2eeBinaryFrame(binFrame)).toBe(true);
    // Binary frame eliminates ~33% Base64 inflation
    expect(binFrame.byteLength).toBeLessThan(jsonBytes * 0.8);

    const decoded = await decryptE2eeBinaryFrame(clientKey, binFrame);
    expect(decoded.seq).toBe(7);
    expect(decoded.plaintext).toBe(largeDiffPayload);

    // Tampering a ciphertext byte MUST fail AES-GCM authentication
    const tampered = new Uint8Array(binFrame);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1]! ^ 0xff) & 0xff;
    await expect(decryptE2eeBinaryFrame(clientKey, tampered)).rejects.toThrow();
  });
});
