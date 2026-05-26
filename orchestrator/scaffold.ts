import { mkdirSync, writeFileSync, existsSync, readdirSync, statSync } from "fs";
import path from "path";
import archiver from "archiver";
import { createWriteStream, readFileSync } from "fs";
import { emitEvent, updateProjectStatus } from "@/lib/events";
import { putObject } from "@/lib/storage";
import { generateAppFiles } from "@/lib/llm";
import { commitAll, pushToOrigin } from "@/lib/git";
import type { BuildBrief } from "@/lib/llm";

// Sanitize LLM-generated paths to prevent traversal outside workspaceDir
function sanitizePath(rawPath: string, workspaceDir: string): string | null {
  const cleaned = rawPath.replace(/^[/\\]+/, "").replace(/\\/g, "/");
  const resolved = path.resolve(workspaceDir, cleaned);
  if (!resolved.startsWith(workspaceDir + path.sep) && resolved !== workspaceDir) return null;
  return resolved;
}

function collectFiles(dir: string, base: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) collectFiles(full, base, acc);
    else acc.push(path.relative(base, full));
  }
  return acc;
}

async function zipDir(dir: string, zipPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = createWriteStream(zipPath);
    const archive = archiver("zip");
    output.on("close", resolve);
    archive.on("error", reject);
    archive.pipe(output);
    archive.glob("**/*", { cwd: dir, ignore: ["*.zip"] });
    archive.finalize();
  });
}

export async function scaffoldProject(
  projectId: string,
  workingPath: string,
  brief: BuildBrief
): Promise<void> {
  await updateProjectStatus(projectId, "scaffolding");
  await emitEvent(projectId, "scaffold.started", { stack: brief.stack });

  try {
    const generated = await generateAppFiles(brief);

    // Write each file, guarding against path traversal
    for (const file of generated.files) {
      const safePath = sanitizePath(file.path, workingPath);
      if (!safePath) {
        await emitEvent(projectId, "scaffold.path_rejected", { path: file.path });
        continue;
      }
      mkdirSync(path.dirname(safePath), { recursive: true });
      writeFileSync(safePath, file.content, "utf8");
      await emitEvent(projectId, "build.file_created", { path: file.path });
    }

    // Commit to working clone and push to bare repo
    commitAll(workingPath, "initial scaffold");
    const pushResult = pushToOrigin(workingPath);
    if (!pushResult.success) throw new Error(`git push failed: ${pushResult.stderr}`);

    await emitEvent(projectId, "scaffold.pushed", { fileCount: generated.files.length });

    // Zip and upload to MinIO for artifact record
    const zipPath = path.join(workingPath, "source.zip");
    await zipDir(workingPath, zipPath);
    await putObject(`${projectId}/source.zip`, readFileSync(zipPath), "application/zip");
    await emitEvent(projectId, "scaffold.completed", { artifactKey: `${projectId}/source.zip` });
  } catch (err) {
    await emitEvent(projectId, "scaffold.failed", { error: String(err) });
    throw err;
  }
}
