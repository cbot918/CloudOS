import { v4 as uuidv4 } from "uuid";
import { getDb } from "@/lib/db";
import { emitEvent, updateProjectStatus } from "@/lib/events";
import { planFromSpec } from "@/lib/llm";
import { initBareAndClone, installPostReceiveHook, getHeadCommit } from "@/lib/git";
import { scaffoldProject } from "./scaffold";
import { deployProject } from "./deploy";
import { observeProject } from "./observe";
import { testDeployment } from "./test";
import { analyzeProject } from "./analyze";

export async function createProject(projectId: string): Promise<void> {
  const db = getDb();
  const result = await db.query("SELECT * FROM projects WHERE id=$1", [projectId]);
  const project = result.rows[0];
  if (!project) throw new Error(`Project ${projectId} not found`);

  await emitEvent(projectId, "project.started", {});

  try {
    // 1. Init bare repo + working clone
    const { bareRepoPath, workingPath } = initBareAndClone(projectId);
    await db.query("UPDATE projects SET repo_path=$1 WHERE id=$2", [bareRepoPath, projectId]);
    await emitEvent(projectId, "git.repo_created", { bareRepoPath });

    // 2. Plan
    await updateProjectStatus(projectId, "planning");
    await emitEvent(projectId, "plan.started", {});
    const brief = await planFromSpec(project.design_doc, project.name);
    await db.query("UPDATE projects SET brief=$1 WHERE id=$2", [JSON.stringify(brief), projectId]);
    await emitEvent(projectId, "plan.generated", {
      appType: brief.appType,
      stack: brief.stack,
      features: brief.features,
    });

    // 3. Scaffold: generate files, commit, push to bare repo
    await scaffoldProject(projectId, workingPath, brief);

    // 4. Install post-receive hook AFTER initial scaffold push (so hook doesn't fire during scaffold)
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
    installPostReceiveHook(bareRepoPath, projectId, baseUrl);

    // 5. First deployment
    const deploymentId = uuidv4();
    const commitSha = getHeadCommit(bareRepoPath);
    await db.query(
      "INSERT INTO deployments (id, project_id, commit_sha, status) VALUES ($1, $2, $3, 'pending')",
      [deploymentId, projectId, commitSha]
    );
    await updateProjectStatus(projectId, "deploying");

    await deployProject(projectId, deploymentId, brief, commitSha);

    // 6. Observe
    const updated = await db.query(
      "SELECT current_deploy_url, current_container_id FROM projects WHERE id=$1",
      [projectId]
    );
    const { current_deploy_url, current_container_id } = updated.rows[0];
    if (current_deploy_url && current_container_id) {
      await observeProject(projectId, deploymentId, current_container_id, current_deploy_url);
      await testDeployment(projectId, deploymentId, current_deploy_url);
    }

    // 7. Analyze
    await analyzeProject(projectId, project.name);

    await updateProjectStatus(projectId, "running");
    await emitEvent(projectId, "project.completed", { deployUrl: current_deploy_url });
  } catch (err) {
    console.error(`[createProject] ${projectId} failed:`, err);
    await updateProjectStatus(projectId, "failed");
    await emitEvent(projectId, "project.failed", { error: String(err) });
  }
}
