/**
 * Where this code is running on Vercel. Every pull request gets a "preview" deployment built from unreviewed code;
 * only the "production" deployment is the live site.
 */
type Env = Record<string, string | undefined>;

export const isPreviewDeployment = (env: Env = process.env): boolean => env.VERCEL_ENV === "preview";

/**
 * Whether the build should apply database migrations. Never for a preview: a preview that shares the production
 * database (the default when the Neon integration is added) would change the live schema before the pull request is
 * reviewed or merged. Set MIGRATE_PREVIEW=1 on a preview that has its own database to migrate it anyway.
 */
export const shouldRunMigrations = (env: Env = process.env): boolean => !isPreviewDeployment(env) || env.MIGRATE_PREVIEW === "1";

/**
 * Whether a preview may send emails and texts. Never by default: a preview has the same GHL connection as the live
 * site, and a message from unreviewed code would reach real clients. Set ALLOW_PREVIEW_MESSAGES=1 on a preview wired
 * to test contacts only.
 */
export const previewBlocksMessages = (env: Env = process.env): boolean => isPreviewDeployment(env) && env.ALLOW_PREVIEW_MESSAGES !== "1";
