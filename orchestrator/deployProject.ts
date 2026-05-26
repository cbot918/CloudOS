import { v4 as uuidv4 } from "uuid";
import { getDb } from "@/lib/db";
import { emitEvent, updateProjectStatus } from "@/lib/events";
import { getHeadCommit } from "@/lib/git";
import { deployProject } from "./deploy";
import { observeProject } from "./observe";
import { testDeployment } from "./test";
import { analyzeProject } from "./analyze";
import type { BuildBrief } from "@/lib/llm";

export async function redeployProject(projectId: string, commitSha?: string): Promise<void> {
  const db = getDb();
  const result = await db.query("SELECT * FROM projects WHERE id=$1", [projectId]);
  const project = result.rows[0];
  if (!project) throw new Error(`Project ${projectId} not found`);

  const bareRepoPath = project.repo_path as string;
  const brief = project.brief as BuildBrief;
  const sha = commitSha ?? getHeadCommit(bareRepoPath);

  const deploymentId = uuidv4();
  await db.query(
    "INSERT INTO deployments (id, project_id, commit_sha, status) VALUES ($1, $2, $3, 'pending')",
    [deploymentId, projectId, sha]
  );

  await updateProjectStatus(projectId, "deploying");
  await emitEvent(projectId, "redeploy.started", { commitSha: sha, triggeredBy: "push" }, deploymentId);

  try {
    await deployProject(projectId, deploymentId, brief, sha);

    const updated = await db.query(
      "SELECT current_deploy_url, current_container_id FROM projects WHERE id=$1",
      [projectId]
    );
    const { current_deploy_url, current_container_id } = updated.rows[0];
    if (current_deploy_url && current_container_id) {
      await observeProject(projectId, deploymentId, current_container_id, current_deploy_url);
      await testDeployment(projectId, deploymentId, current_deploy_url);
    }

    await analyzeProject(projectId, project.name);
    await emitEvent(projectId, "redeploy.completed", { deployUrl: current_deploy_url }, deploymentId);
  } catch (err) {
    await updateProjectStatus(projectId, "failed");
    await emitEvent(projectId, "redeploy.failed", { error: String(err) }, deploymentId);
  }
}
