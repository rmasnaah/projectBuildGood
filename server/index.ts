import { createServer } from "node:http";
import path from "node:path";
import express from "express";
import { app, rootDir, isProduction } from "./app.js";

const port = Number(process.env.PORT) || 5000;

/** Local/Replit entry only: a persistent listen()-based server. Vercel never imports
 * this file (api/index.ts imports server/app.ts directly), specifically so that vite
 * — a heavy, dev-only, native-binding-dependent devDependency — is never pulled into
 * the deployed serverless function's bundle. */
async function start(): Promise<void> {
  const httpServer = createServer(app);
  if (isProduction) {
    app.use(express.static(path.resolve(rootDir, "../dist")));
    app.get(/.*/, (_req, res) => res.sendFile(path.resolve(rootDir, "../dist/index.html")));
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      configFile: path.resolve(rootDir, "../vite.config.ts"),
      // Share the application listener instead of opening Vite's separate
      // WebSocket port, which can be mistaken for the public web service.
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(port, "0.0.0.0", () => {
    console.log(`First Guard listening on port ${port}`);
  });
}

start().catch((error) => {
  console.error("Failed to start First Guard:", error);
  process.exit(1);
});
