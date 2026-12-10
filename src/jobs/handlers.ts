// Job handlers registered in registry.ts (owner: Director). Each builds the production TickDeps lazily, so
// importing this module (e.g. from the route or a test) opens no connection and reads no secret.
import type { JobContext } from "./runtime";
import { defaultTickDeps } from "./deps";
import { runReconcile, runReport, runTick } from "./tick";

export const tickHandler = (ctx: JobContext) => runTick(ctx, defaultTickDeps());
export const reportHandler = (ctx: JobContext) => runReport(ctx, defaultTickDeps());
export const reconcileHandler = (ctx: JobContext) => runReconcile(ctx, defaultTickDeps());
