import { getDb, type Event, type Project, type Deployment } from "./db";

export async function emitEvent(
  projectId: string,
  type: string,
  payload: Record<string, unknown> = {},
  deploymentId?: string
): Promise<void> {
  const db = getDb();
  await db.query(
    "INSERT INTO events (project_id, deployment_id, type, payload) VALUES ($1, $2, $3, $4)",
    [projectId, deploymentId ?? null, type, JSON.stringify(payload)]
  );
}

export async function getEvents(projectId: string): Promise<Event[]> {
  const db = getDb();
  const result = await db.query<Event>(
    "SELECT * FROM events WHERE project_id = $1 ORDER BY id ASC",
    [projectId]
  );
  return result.rows;
}

export async function getProject(projectId: string): Promise<Project | null> {
  const db = getDb();
  const result = await db.query<Project>(
    "SELECT * FROM projects WHERE id = $1",
    [projectId]
  );
  return result.rows[0] ?? null;
}

export async function getDeployments(projectId: string): Promise<Deployment[]> {
  const db = getDb();
  const result = await db.query<Deployment>(
    "SELECT * FROM deployments WHERE project_id = $1 ORDER BY created_at DESC LIMIT 20",
    [projectId]
  );
  return result.rows;
}

export async function updateProjectStatus(
  projectId: string,
  status: string,
  extra: Record<string, unknown> = {}
): Promise<void> {
  const db = getDb();
  const fields = Object.keys(extra);
  if (fields.length === 0) {
    await db.query(
      "UPDATE projects SET status=$1, updated_at=NOW() WHERE id=$2",
      [status, projectId]
    );
  } else {
    const sets = fields.map((f, i) => `${f}=$${i + 3}`).join(", ");
    const vals = fields.map((f) => extra[f]);
    await db.query(
      `UPDATE projects SET status=$1, updated_at=NOW(), ${sets} WHERE id=$2`,
      [status, projectId, ...vals]
    );
  }
}

export async function updateDeploymentStatus(
  deploymentId: string,
  status: string,
  extra: Record<string, unknown> = {}
): Promise<void> {
  const db = getDb();
  const fields = Object.keys(extra);
  if (fields.length === 0) {
    await db.query("UPDATE deployments SET status=$1 WHERE id=$2", [status, deploymentId]);
  } else {
    const sets = fields.map((f, i) => `${f}=$${i + 3}`).join(", ");
    const vals = fields.map((f) => extra[f]);
    await db.query(
      `UPDATE deployments SET status=$1, ${sets} WHERE id=$2`,
      [status, ...vals, deploymentId]
    );
  }
}

export async function saveBuildLog(deploymentId: string, log: string): Promise<void> {
  const db = getDb();
  await db.query("UPDATE deployments SET build_log=$1 WHERE id=$2", [log.slice(0, 200_000), deploymentId]);
}

export async function getLatestBuildLog(projectId: string): Promise<string | null> {
  const db = getDb();
  const result = await db.query(
    "SELECT build_log FROM deployments WHERE project_id=$1 AND build_log IS NOT NULL ORDER BY created_at DESC LIMIT 1",
    [projectId]
  );
  return (result.rows[0]?.build_log as string | null) ?? null;
}

export async function allocatePort(projectId: string): Promise<number> {
  const db = getDb();
  const base = parseInt(process.env.DEPLOY_PORT_START ?? "4000", 10);

  // Check if project already has a port
  const existing = await db.query("SELECT port FROM ports WHERE project_id=$1", [projectId]);
  if (existing.rows.length > 0) return existing.rows[0].port as number;

  // Allocate next available port
  const maxResult = await db.query("SELECT COALESCE(MAX(port), $1 - 1) + 1 AS port FROM ports", [base]);
  const port = maxResult.rows[0].port as number;
  await db.query(
    "INSERT INTO ports (port, project_id) VALUES ($1, $2) ON CONFLICT (project_id) DO NOTHING",
    [port, projectId]
  );
  return port;
}
