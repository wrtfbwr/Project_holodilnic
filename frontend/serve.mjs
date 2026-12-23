import http from "node:http";
import https from "node:https";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
const target = new URL(process.env.API_TARGET || "http://127.0.0.1:8000");
const port = Number(process.env.PORT || 5180);
const host = process.env.HOST || "127.0.0.1";
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};
http
  .createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    if (
      /^\/(auth|fridge|products|categories|entries|batches|recipes|cookings|reports|write-offs|write-off-reasons|health|docs|redoc|openapi\.json)(\/|$)/.test(
        path,
      )
    ) {
      const proxy = (target.protocol === "https:" ? https : http).request(
        target,
        {
          method: req.method,
          path: req.url,
          headers: req.headers,
        },
        (upstream) => {
          res.writeHead(upstream.statusCode, upstream.headers);
          upstream.pipe(res);
        },
      );
      proxy.on("error", () => {
        if (!res.headersSent)
          res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Сервер FoodStock недоступен" }));
      });
      req.pipe(proxy);
      return;
    }
    const file = path === "/" ? "index.html" : path.slice(1);
    if (file === "index.html" || /^assets\/[\w.-]+$/.test(file)) {
      try {
        const body = await readFile(new URL("./dist/" + file, import.meta.url));
        res.writeHead(200, {
          "Content-Type": types[extname(file)] || "application/octet-stream",
        });
        res.end(body);
        return;
      } catch {}
    }
    res.writeHead(404).end();
  })
  .listen(port, host, () => console.log(`http://${host}:${port}`));
