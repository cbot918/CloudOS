import { spawnSync } from "child_process";
import { mkdirSync, writeFileSync, chmodSync } from "fs";
import path from "path";

interface GitResult {
  success: boolean;
  stdout: string;
  stderr: string;
}

function git(args: string[], opts: { cwd?: string } = {}): GitResult {
  const r = spawnSync("git", args, {
    cwd: opts.cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
  });
  return {
    success: (r.status ?? 1) === 0,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function gitOrThrow(args: string[], opts: { cwd?: string } = {}): string {
  const r = git(args, opts);
  if (!r.success) throw new Error(`git ${args[0]} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

export interface RepoInfo {
  bareRepoPath: string;
  workingPath: string;
}

export function initBareAndClone(projectId: string): RepoInfo {
  const bareRepoPath = path.join(process.cwd(), "repos", `${projectId}.git`);
  const workingPath = path.join(process.cwd(), "workspaces", projectId);

  mkdirSync(bareRepoPath, { recursive: true });
  mkdirSync(path.join(process.cwd(), "workspaces"), { recursive: true });

  // Init bare repo and set default branch to main
  gitOrThrow(["init", "--bare", bareRepoPath]);
  git(["symbolic-ref", "HEAD", "refs/heads/main"], { cwd: bareRepoPath });

  // Clone bare repo to working dir
  gitOrThrow(["clone", bareRepoPath, workingPath]);

  // Configure committer identity
  git(["config", "user.email", "cloudos@local"], { cwd: workingPath });
  git(["config", "user.name", "CloudOS"], { cwd: workingPath });

  return { bareRepoPath, workingPath };
}

export function commitAll(dir: string, message: string): GitResult {
  git(["add", "-A"], { cwd: dir });
  return git(["commit", "-m", message, "--allow-empty"], { cwd: dir });
}

export function pushToOrigin(workingPath: string): GitResult {
  return git(["push", "--set-upstream", "origin", "main"], { cwd: workingPath });
}

// Extract working tree from bare repo into destDir using git archive (no .git dir)
export function archiveToDir(bareRepoPath: string, commitSha: string, destDir: string): GitResult {
  mkdirSync(destDir, { recursive: true });
  // git archive | tar -x
  const archive = spawnSync(
    "git",
    ["--git-dir", bareRepoPath, "archive", commitSha],
    { encoding: "buffer", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } }
  );
  if ((archive.status ?? 1) !== 0) {
    return { success: false, stdout: "", stderr: archive.stderr?.toString() ?? "git archive failed" };
  }
  const tar = spawnSync("tar", ["-x", "-C", destDir], {
    input: archive.stdout,
    encoding: "buffer",
  });
  return {
    success: (tar.status ?? 1) === 0,
    stdout: "",
    stderr: tar.stderr?.toString() ?? "",
  };
}

// Clone bare repo for a self-heal commit
export function cloneForFix(bareRepoPath: string, destDir: string): GitResult {
  mkdirSync(path.dirname(destDir), { recursive: true });
  const r = git(["clone", bareRepoPath, destDir]);
  if (!r.success) return r;
  git(["config", "user.email", "cloudos@local"], { cwd: destDir });
  git(["config", "user.name", "CloudOS"], { cwd: destDir });
  return r;
}

export function pushFix(fixDir: string): GitResult {
  git(["add", "-A"], { cwd: fixDir });
  git(["commit", "-m", "auto-fix: resolve build error"], { cwd: fixDir });
  return git(["push", "origin", "HEAD:main"], { cwd: fixDir });
}

export function getHeadCommit(bareRepoPath: string): string {
  return gitOrThrow(["--git-dir", bareRepoPath, "rev-parse", "HEAD"]);
}

export function installPostReceiveHook(bareRepoPath: string, projectId: string, baseUrl: string): void {
  const hookPath = path.join(bareRepoPath, "hooks", "post-receive");
  const hookContent = `#!/bin/sh
while read oldrev newrev refname; do
  curl -s -X POST "${baseUrl}/api/projects/${projectId}/deploy" \\
    -H "Content-Type: application/json" \\
    -d "{\\"commit\\": \\"$newrev\\"}" &
done
`;
  writeFileSync(hookPath, hookContent);
  chmodSync(hookPath, 0o755);
}
