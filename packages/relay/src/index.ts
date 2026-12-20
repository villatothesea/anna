import { AnnaRelayServer } from "./relay-server.ts";

export { AnnaRelayServer } from "./relay-server.ts";
export type {
  RelayHealthSnapshot,
  RelayHostSummary,
  RelayServerOptions,
} from "./relay-server.ts";

function main(): void {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "0.0.0.0";
  const relaySecret = process.env.RELAY_SECRET ?? "";

  const relay = new AnnaRelayServer({ host, port, relaySecret });
  const info = relay.start();
  console.log(
    `[anna-relay] Listening on ${info.httpUrl} (ws=${info.wsUrl}, auth=${relaySecret ? "secret" : "open"})`,
  );

  const shutdown = (signal: string) => {
    console.log(`[anna-relay] Received ${signal}, shutting down...`);
    relay.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

if (import.meta.main) {
  main();
}
