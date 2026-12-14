/** Vercel entry point: every /api/* request is rewritten here (see vercel.json).
 * Imports server/app.ts (not server/index.ts) specifically so vite — a dev-only,
 * native-binding-dependent devDependency — never gets pulled into this function. */
import { app } from "../server/app.js";

export default app;
