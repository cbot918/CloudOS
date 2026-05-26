import { NextRequest, NextResponse } from "next/server";
import { getProject } from "@/lib/events";
import { redeployProject } from "@/orchestrator/deployProject";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const project = await getProject(id);
  if (!project) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Guard: don't spawn a parallel deploy if one is already in progress
  if (project.status === "deploying" || project.status === "scaffolding" || project.status === "planning") {
    return NextResponse.json({ message: "deploy already in progress" }, { status: 409 });
  }

  const body = await req.json().catch(() => ({}));
  const commitSha = body.commit as string | undefined;

  // Fire and forget
  redeployProject(id, commitSha).catch(console.error);

  return NextResponse.json({ message: "deploy triggered" }, { status: 202 });
}
