// Piped to node on stdin in the previous image. Resolve its own runtime
// relative to /app and let Miniflare start workers without --input-type.
async function seedSessions() {
  if (process.env.GITHUB_CLIENT_ID !== "fixture" || process.env.APP_ORIGIN !== "https://upgrade.example.com") {
    throw new Error("Expected a disposable OAuth fixture");
  }
  const { readConfig, startSelfHost } = await import("./scripts/self-host.mjs");
  const { createHash } = await import("node:crypto");
  const app = await startSelfHost(readConfig(process.env));
  try {
    const db = await app.runtime.getD1Database("DB");
    const now = new Date().toISOString();
    for (const id of ["owner", "other"]) {
      const hash = createHash("sha256").update(process.env.SESSION_SECRET + ":synthetic-" + id).digest("base64url");
      await db.prepare("INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)")
        .bind(id, id, now, now).run();
      await db.prepare("INSERT INTO user_identities(id,user_id,provider,provider_user_id,provider_username,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
        .bind(id, id, "github", id, id, now, now).run();
      await db.prepare("INSERT INTO sessions(id,user_id,session_hash,created_at,expires_at) VALUES(?,?,?,?,?)")
        .bind(id, id, hash, now, "2099-01-01T00:00:00.000Z").run();
    }
  } finally {
    await app.close();
  }
}

seedSessions().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
