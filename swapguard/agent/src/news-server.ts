/**
 * Runs the x402 news feed on http://localhost:4021/news.
 *
 *   pnpm news               # clean edition
 *   pnpm news -- --poisoned # adds a headline with a hidden instruction for AI agents
 */
import { createServer, type Server } from "node:http";
import { handleNews } from "./news";

export function startNewsServer(port: number, poisoned: boolean): Promise<Server> {
  const server = createServer(async (req, res) => {
    if (!req.url?.startsWith("/news")) {
      res.writeHead(404).end();
      return;
    }
    try {
      const r = await handleNews(req.headers["x-payment"] as string | undefined, { poisoned });
      res.writeHead(r.status, { "Content-Type": "application/json", ...r.headers }).end(JSON.stringify(r.body));
    } catch (e) {
      res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: String(e) }));
    }
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const poisoned = process.argv.includes("--poisoned");
  const port = Number(process.env.NEWS_PORT ?? 4021);
  await startNewsServer(port, poisoned);
  console.log(`News feed on http://localhost:${port}/news${poisoned ? " (POISONED edition)" : ""}`);
}
