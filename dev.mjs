// Local dev runner (no dependencies): serves /public and hands everything else to the Netlify Server entry.
// Usage: node dev.mjs   (or `netlify dev` with Netlify CLI 27.17+, which does the same thing)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import app from "./netlify/server/index.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const port = Number(process.env.PORT || 8888);
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) return app.emit("request", req, res);
    let file = url.pathname.startsWith("/r/") || url.pathname.startsWith("/tv/") ? "/index.html" : url.pathname;
    if (file === "/") file = "/index.html";
    const full = path.normalize(path.join(root, file));
    if (!full.startsWith(root) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      return res.end("Not found");
    }
    res.writeHead(200, { "content-type": types[path.extname(full)] || "application/octet-stream" });
    fs.createReadStream(full).pipe(res);
  })
  .listen(port, () => console.log(`Naughty Elf: http://localhost:${port}`));
