import { subscribe, getBufferLength } from "@/lib/logBus";
import { getLatestBuildLog } from "@/lib/events";
import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: projectId } = await params;

  const stream = new ReadableStream({
    async start(controller) {
      const enc = new TextEncoder();

      const send = (data: string) => {
        try {
          controller.enqueue(enc.encode(data));
        } catch {
          // client disconnected
        }
      };

      // Subscribe first so no live events are missed while we load DB fallback
      const unsub = subscribe(projectId, (line) => {
        send(`data: ${JSON.stringify(line)}\n\n`);
      });

      // subscribe() synchronously replays the ring buffer.
      // If the buffer was empty (server restart / old project), fall back to DB.
      if (getBufferLength(projectId) === 0) {
        const dbLog = await getLatestBuildLog(projectId);
        if (dbLog) {
          for (const line of dbLog.split("\n")) {
            if (line.trim()) send(`data: ${JSON.stringify(line)}\n\n`);
          }
        }
      }

      // Keepalive every 15s
      const keepalive = setInterval(() => {
        send(": keepalive\n\n");
      }, 15_000);

      request.signal.addEventListener("abort", () => {
        unsub();
        clearInterval(keepalive);
        try { controller.close(); } catch { /* already closed */ }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    },
  });
}
