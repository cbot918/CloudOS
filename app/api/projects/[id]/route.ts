import { NextRequest, NextResponse } from "next/server";
import { getProject, getEvents, getDeployments } from "@/lib/events";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const [project, events, deployments] = await Promise.all([
    getProject(id),
    getEvents(id),
    getDeployments(id),
  ]);
  if (!project) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ project, events, deployments });
}
