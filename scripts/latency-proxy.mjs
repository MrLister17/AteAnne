#!/usr/bin/env node
/**
 * Local TCP proxy that adds a fixed delay in each direction, so a load test
 * against a local PostgreSQL behaves like a hosted one (Vercel → Supabase
 * pooler is a network hop, localhost is not). Development tool only.
 *
 *   node scripts/latency-proxy.mjs --listen 55432 --target 127.0.0.1:5432 --delay 1
 *
 * --delay is milliseconds each way (1 → about 2 ms per round trip). Equal
 * delays keep chunk order because Node fires equal timers in order.
 */
import net from "node:net";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const listen = Number(args.listen ?? 55432);
const [targetHost, targetPort] = String(args.target ?? "127.0.0.1:5432").split(":");
const delay = Number(args.delay ?? 1);

function pipeDelayed(from, to) {
  from.on("data", (chunk) => setTimeout(() => to.writable && to.write(chunk), delay));
  from.on("end", () => setTimeout(() => to.end(), delay));
  from.on("error", () => to.destroy());
}

const server = net.createServer((client) => {
  client.setNoDelay(true);
  const upstream = net.connect(Number(targetPort), targetHost, () => upstream.setNoDelay(true));
  pipeDelayed(client, upstream);
  pipeDelayed(upstream, client);
  client.on("close", () => upstream.destroy());
  upstream.on("close", () => client.destroy());
});
server.listen(listen, "127.0.0.1", () => console.log(`latency proxy :${listen} → ${targetHost}:${targetPort} (+${delay} ms each way)`));
