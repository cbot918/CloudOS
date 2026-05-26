import { spawnSync, spawn } from "child_process";
import { emitEvent } from "@/lib/events";
import { publish } from "@/lib/logBus";

export async function observeProject(
  projectId: string,
  deploymentId: string,
  containerId: string,
  deployUrl: string
): Promise<void> {
  // Stream runtime logs to the bus, kill after health check completes
  const shortId = containerId.slice(0, 12);
  publish(projectId, `$ docker logs -f ${shortId}`);
  const followProc = spawn("docker", ["logs", "-f", "--tail", "50", containerId]);
  const onData = (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split("\n")) {
      if (line.trim()) publish(projectId, line);
    }
  };
  followProc.stdout.on("data", onData);
  followProc.stderr.on("data", onData);

  // Collect snapshot for event
  const logResult = spawnSync("docker", ["logs", "--tail", "50", containerId], { encoding: "utf8" });
  const logs = (logResult.stdout ?? "") + (logResult.stderr ?? "");
  await emitEvent(projectId, "runtime.log", { content: logs.slice(-3000) }, deploymentId);

  // Health check
  let healthy = false;
  let statusCode: number | null = null;
  try {
    const res = await fetch(deployUrl, { signal: AbortSignal.timeout(5000) });
    statusCode = res.status;
    healthy = res.status < 500;
  } catch {
    healthy = false;
  }

  // Kill follow once health check is done
  followProc.kill();

  await emitEvent(projectId, "runtime.health", { url: deployUrl, healthy, statusCode }, deploymentId);
}
