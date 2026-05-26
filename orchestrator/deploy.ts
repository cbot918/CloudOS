import { spawnSync, spawn } from "child_process";
import { existsSync, writeFileSync, readdirSync, readFileSync, mkdirSync, rmSync } from "fs";
import path from "path";
import { getDb } from "@/lib/db";
import { emitEvent, updateProjectStatus, updateDeploymentStatus, allocatePort, saveBuildLog } from "@/lib/events";
import { fixBuildError } from "@/lib/llm";
import { archiveToDir, cloneForFix, pushFix, getHeadCommit } from "@/lib/git";
import type { BuildBrief } from "@/lib/llm";
import { publish } from "@/lib/logBus";

function streamCommand(
  projectId: string,
  header: string,
  cmd: string,
  args: string[],
  opts: { cwd?: string }
): Promise<{ code: number; log: string }> {
  return new Promise((resolve) => {
    publish(projectId, header);
    const chunks: string[] = [];
    const proc = spawn(cmd, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });

    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      chunks.push(text);
      for (const line of text.split("\n")) {
        if (line.trim()) publish(projectId, line);
      }
    };

    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    proc.on("close", (code) => {
      resolve({ code: code ?? 1, log: chunks.join("") });
    });
    proc.on("error", (err) => {
      const msg = `[error] ${err.message}`;
      publish(projectId, msg);
      chunks.push(msg);
      resolve({ code: 1, log: chunks.join("") });
    });
  });
}

async function dockerBuild(projectId: string, buildDir: string, imageName: string): Promise<{ success: boolean; log: string }> {
  // Write .dockerignore to exclude .git if present
  writeFileSync(path.join(buildDir, ".dockerignore"), ".git\n*.zip\n");

  const { code, log } = await streamCommand(
    projectId,
    `$ docker build -t ${imageName} .`,
    "docker",
    ["build", "-t", imageName, "."],
    { cwd: buildDir }
  );
  return { success: code === 0, log };
}

function collectRelativePaths(dir: string): string[] {
  const result: string[] = [];
  function walk(d: string) {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "*.zip") continue;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else result.push(path.relative(dir, full));
    }
  }
  walk(dir);
  return result;
}

const LOCKFILES = ["package-lock.json", "yarn.lock", "pnpm-lock.yaml"];

function hasBuildScript(buildDir: string): boolean {
  const pkgPath = path.join(buildDir, "package.json");
  if (!existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    return typeof pkg?.scripts?.build === "string";
  } catch {
    return false;
  }
}

function isDevServerDockerfile(content: string): boolean {
  return /^(CMD|ENTRYPOINT)\s+.*?(npm\s+run\s+dev|yarn\s+dev|pnpm\s+dev|\bvite\b(?!\s+build))/m.test(content);
}

function sanitizeDockerfile(buildDir: string, brief: BuildBrief): void {
  const dockerfilePath = path.join(buildDir, "Dockerfile");
  if (!existsSync(dockerfilePath)) return;

  let content = readFileSync(dockerfilePath, "utf8");
  let changed = false;

  // Phase A: fix missing lockfile references (independent of Phase B)
  const missingLockfiles = new Set(
    LOCKFILES.filter((f) => !existsSync(path.join(buildDir, f)))
  );
  if (missingLockfiles.size > 0) {
    content = content.replace(/^(COPY\s+)(.*?)(\s+\.\/)$/gm, (match, prefix, sources, dest) => {
      const parts = sources.trim().split(/\s+/);
      const filtered = parts.filter((p: string) => !missingLockfiles.has(p));
      if (filtered.length === parts.length) return match;
      changed = true;
      if (filtered.length === 1 && filtered[0] === "package.json") {
        return `${prefix}package*.json${dest}`;
      }
      return filtered.length > 0 ? `${prefix}${filtered.join(" ")}${dest}` : "";
    });
    if (missingLockfiles.has("package-lock.json")) {
      const before = content;
      content = content.replace(/\bnpm\s+ci\b/g, "npm install");
      if (content !== before) changed = true;
    }
  }

  // Phase B: rewrite dev-server Dockerfiles to multi-stage prod build + nginx
  let phaseBRan = false;
  if (isDevServerDockerfile(content) && hasBuildScript(buildDir)) {
    const port = brief.port;
    content = `FROM node:20 AS build
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build
FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
RUN sed -i 's/listen[[:space:]]*80;/listen ${port};/g' /etc/nginx/conf.d/default.conf
EXPOSE ${port}
`;
    changed = true;
    phaseBRan = true;
    console.log(`[sanitizeDockerfile] rewrote dev-server Dockerfile to multi-stage nginx build (port ${port})`);
  }

  if (changed) {
    if (!phaseBRan) {
      console.log("[sanitizeDockerfile] rewrote Dockerfile to remove missing lockfile references");
    }
    writeFileSync(dockerfilePath, content, "utf8");
  }
}

function ensureDockerfile(buildDir: string, brief: BuildBrief): void {
  const dockerfilePath = path.join(buildDir, "Dockerfile");
  if (existsSync(dockerfilePath)) return;

  const { dockerBaseImage, entryFile, port } = brief;
  let content: string;

  if (dockerBaseImage.startsWith("node")) {
    content = `FROM ${dockerBaseImage}
WORKDIR /app
COPY package*.json ./
RUN npm install --production 2>/dev/null || true
COPY . .
EXPOSE ${port}
CMD ["node", "${entryFile}"]
`;
  } else if (dockerBaseImage.startsWith("python")) {
    content = `FROM ${dockerBaseImage}
WORKDIR /app
COPY requirements*.txt ./
RUN pip install --no-cache-dir -r requirements.txt 2>/dev/null || true
COPY . .
EXPOSE ${port}
CMD ["python", "${entryFile}"]
`;
  } else {
    content = `FROM ${dockerBaseImage}
COPY . /usr/share/nginx/html
EXPOSE ${port}
`;
  }
  writeFileSync(dockerfilePath, content);
}

export async function deployProject(
  projectId: string,
  deploymentId: string,
  brief: BuildBrief,
  commitSha: string
): Promise<void> {
  await updateDeploymentStatus(deploymentId, "building", { commit_sha: commitSha });
  await emitEvent(projectId, "deploy.started", { commitSha }, deploymentId);

  const bareRepoPath = path.join(process.cwd(), "repos", `${projectId}.git`);
  const buildDir = path.join(process.cwd(), "build", deploymentId);

  try {
    // Extract working tree from bare repo (no .git)
    const archiveResult = archiveToDir(bareRepoPath, commitSha, buildDir);
    if (!archiveResult.success) throw new Error(`git archive failed: ${archiveResult.stderr}`);

    ensureDockerfile(buildDir, brief);
    sanitizeDockerfile(buildDir, brief);

    const imageName = `cloudos-${projectId.slice(0, 8)}`;
    let fullBuildLog = "";

    // First build attempt
    const build1 = await dockerBuild(projectId, buildDir, imageName);
    fullBuildLog += build1.log;
    await emitEvent(projectId, "deploy.build_attempted", {
      success: build1.success,
      logPreview: build1.log.slice(-1500),
    }, deploymentId);
    await saveBuildLog(deploymentId, fullBuildLog);

    let buildSuccess = build1.success;

    // Self-heal: one retry on build failure
    if (!build1.success) {
      await emitEvent(projectId, "deploy.self_heal_started", {}, deploymentId);
      try {
        const currentFiles = collectRelativePaths(buildDir);
        const fixes = await fixBuildError(brief, currentFiles, build1.log);

        // Apply fixes to buildDir
        for (const fix of fixes) {
          const safePath = path.join(buildDir, fix.path.replace(/^[/\\]+/, ""));
          if (!safePath.startsWith(buildDir)) continue; // path traversal guard
          mkdirSync(path.dirname(safePath), { recursive: true });
          writeFileSync(safePath, fix.content, "utf8");
        }

        await emitEvent(projectId, "deploy.self_heal_fixed", { filesFixed: fixes.map(f => f.path) }, deploymentId);

        // Commit fix to bare repo so user gets it on next pull
        const fixCloneDir = path.join(process.cwd(), "build", `${deploymentId}-fix`);
        const cloneResult = cloneForFix(bareRepoPath, fixCloneDir);
        if (cloneResult.success) {
          // Copy fixed files into the clone
          for (const fix of fixes) {
            const srcPath = path.join(buildDir, fix.path.replace(/^[/\\]+/, ""));
            const destPath = path.join(fixCloneDir, fix.path.replace(/^[/\\]+/, ""));
            if (existsSync(srcPath)) {
              mkdirSync(path.dirname(destPath), { recursive: true });
              writeFileSync(destPath, readFileSync(srcPath));
            }
          }
          pushFix(fixCloneDir); // post-receive fires but deploy API returns 409 (deploying in progress)
          rmSync(fixCloneDir, { recursive: true, force: true });
        }

        // Second build from fixed buildDir
        const build2 = await dockerBuild(projectId, buildDir, imageName);
        fullBuildLog += "\n\n--- self-heal retry ---\n\n" + build2.log;
        await saveBuildLog(deploymentId, fullBuildLog);
        await emitEvent(projectId, "deploy.build_retry", {
          success: build2.success,
          logPreview: build2.log.slice(-1500),
        }, deploymentId);

        buildSuccess = build2.success;
        if (!build2.success) throw new Error(`Build failed after self-heal: ${build2.log.slice(-500)}`);
      } catch (healErr) {
        await emitEvent(projectId, "deploy.self_heal_failed", { error: String(healErr) }, deploymentId);
        throw healErr;
      }
    }

    if (!buildSuccess) throw new Error("Docker build failed");

    // Stable port per project
    const hostPort = await allocatePort(projectId);

    // Stop old container if any
    const db = getDb();
    const project = await db.query("SELECT current_container_id FROM projects WHERE id=$1", [projectId]);
    const oldContainer = project.rows[0]?.current_container_id as string | null;
    if (oldContainer) {
      spawnSync("docker", ["stop", oldContainer], { encoding: "utf8" });
      spawnSync("docker", ["rm", oldContainer], { encoding: "utf8" });
    }

    // Run new container
    const containerName = `cloudos-${projectId.slice(0, 8)}-${deploymentId.slice(0, 6)}`;
    publish(projectId, `$ docker run -d --name ${containerName} -p ${hostPort}:${brief.port} ${imageName}`);
    const runResult = spawnSync(
      "docker",
      ["run", "-d", "--name", containerName, "-p", `${hostPort}:${brief.port}`, "--restart", "unless-stopped", imageName],
      { encoding: "utf8" }
    );

    if ((runResult.status ?? 1) !== 0) {
      const log = (runResult.stdout ?? "") + (runResult.stderr ?? "");
      throw new Error(`docker run failed: ${log}`);
    }

    const containerId = (runResult.stdout ?? "").trim();
    publish(projectId, `container ${containerId.slice(0, 12)} started on port ${hostPort}`);
    const deployUrl = `http://localhost:${hostPort}`;

    await updateProjectStatus(projectId, "running", {
      current_deploy_url: deployUrl,
      current_container_id: containerId,
      current_port: hostPort,
    });
    await updateDeploymentStatus(deploymentId, "running", { deploy_url: deployUrl, container_id: containerId });
    await emitEvent(projectId, "deploy.completed", { deployUrl, containerId, hostPort }, deploymentId);

    // Clean build dir
    rmSync(buildDir, { recursive: true, force: true });
  } catch (err) {
    await updateProjectStatus(projectId, "failed");
    await updateDeploymentStatus(deploymentId, "failed");
    await emitEvent(projectId, "deploy.failed", { error: String(err) }, deploymentId);
    rmSync(buildDir, { recursive: true, force: true });
    throw err;
  }
}
