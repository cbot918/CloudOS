import { analyzeLogs } from "@/lib/llm";
import { getEvents, emitEvent } from "@/lib/events";
import { getDb } from "@/lib/db";

export async function analyzeProject(projectId: string, name: string): Promise<void> {
  await emitEvent(projectId, "analysis.started", {});
  try {
    const events = await getEvents(projectId);
    const summary = await analyzeLogs(name, events);
    await getDb().query("UPDATE projects SET analysis=$1 WHERE id=$2", [summary, projectId]);
    await emitEvent(projectId, "analysis.generated", { preview: summary.slice(0, 500) });
  } catch (err) {
    await emitEvent(projectId, "analysis.failed", { error: String(err) });
  }
}
