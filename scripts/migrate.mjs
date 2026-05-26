import pg from "pg";
// env loaded via --env-file=.env flag in npm script

const pool = new pg.Pool({ connectionString: process.env.POSTGRES_URL, ssl: false });

// Drop old schema (POC — no production data)
await pool.query(`
  DROP TABLE IF EXISTS events CASCADE;
  DROP TABLE IF EXISTS ports CASCADE;
  DROP TABLE IF EXISTS deployments CASCADE;
  DROP TABLE IF EXISTS runs CASCADE;
  DROP TABLE IF EXISTS projects CASCADE;
`);

await pool.query(`
  CREATE TABLE IF NOT EXISTS projects (
    id                  TEXT PRIMARY KEY,
    name                TEXT NOT NULL,
    design_doc          TEXT NOT NULL,
    brief               JSONB,
    repo_path           TEXT,
    status              TEXT NOT NULL DEFAULT 'pending',
    current_deploy_url  TEXT,
    current_container_id TEXT,
    current_port        INT,
    analysis            TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS deployments (
    id          TEXT PRIMARY KEY,
    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    commit_sha  TEXT,
    status      TEXT NOT NULL DEFAULT 'pending',
    deploy_url  TEXT,
    container_id TEXT,
    build_log   TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS deployments_project_idx ON deployments (project_id);

  CREATE TABLE IF NOT EXISTS events (
    id          BIGSERIAL PRIMARY KEY,
    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    deployment_id TEXT,
    type        TEXT NOT NULL,
    payload     JSONB NOT NULL DEFAULT '{}',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS events_project_idx ON events (project_id);

  CREATE TABLE IF NOT EXISTS ports (
    port        INT PRIMARY KEY,
    project_id  TEXT NOT NULL UNIQUE
  );
`);

console.log("Migration complete.");
await pool.end();
