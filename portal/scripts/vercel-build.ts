/**
 * Vercel's build command (`npm run vercel-build`): apply database migrations, then build the site.
 * Preview deployments skip the migration step (see src/lib/deployEnv.ts) so they can never change the live database.
 */
import { spawnSync } from "node:child_process";
import { isPreviewDeployment, shouldRunMigrations } from "../src/lib/deployEnv";

function run(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

if (shouldRunMigrations()) {
  run("prisma", ["migrate", "deploy"]);
} else {
  console.log(`[vercel-build] ${isPreviewDeployment() ? "Preview deployment" : "Deployment"}: skipping "prisma migrate deploy" so this build cannot change the live database. Set MIGRATE_PREVIEW=1 if this preview has its own database.`);
}
run("next", ["build"]);
