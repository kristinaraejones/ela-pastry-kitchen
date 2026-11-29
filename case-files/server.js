// Minimal static file server for local dev. The game itself has no backend
// and no data leaves the browser — this just serves the static files, since
// ES module imports and fetch() need http:// rather than file://.

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, extname, join, normalize } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 5173;

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const server = createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent(req.url.split("?")[0]);
    const safePath = normalize(urlPath).replace(/^(\.\.[/\\])+/, "");
    const filePath = join(
      __dirname,
      safePath === "/" ? "index.html" : safePath
    );

    if (!filePath.startsWith(__dirname)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    const fileStat = await stat(filePath).catch(() => null);
    const resolvedPath =
      fileStat && fileStat.isDirectory() ? join(filePath, "index.html") : filePath;

    const body = await readFile(resolvedPath);
    const type = CONTENT_TYPES[extname(resolvedPath)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type });
    res.end(body);
  } catch (err) {
    res.writeHead(404);
    res.end("Not found");
  }
});

server.listen(PORT, () => {
  console.log(`Root & Bloom: Case Files running at http://localhost:${PORT}`);
});
