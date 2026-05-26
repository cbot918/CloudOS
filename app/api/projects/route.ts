import { NextRequest, NextResponse } from "next/server";
import { v4 as uuidv4 } from "uuid";
import { getDb } from "@/lib/db";
import { createProject } from "@/orchestrator/createProject";

export async function POST(req: NextRequest) {
  const { name, design_doc } = await req.json();
  if (!name?.trim() || !design_doc?.trim()) {
    return NextResponse.json({ error: "name and design_doc are required" }, { status: 400 });
  }

  const projectId = uuidv4();
  const db = getDb();
  await db.query(
    "INSERT INTO projects (id, name, design_doc) VALUES ($1, $2, $3)",
    [projectId, name.trim(), design_doc.trim()]
  );

  // Fire and forget — pipeline runs async
  createProject(projectId).catch(console.error);

  return NextResponse.json({ id: projectId }, { status: 201 });
}

export async function GET() {
  const db = getDb();
  const result = await db.query(
    "SELECT id, name, status, current_deploy_url, current_port, created_at FROM projects ORDER BY created_at DESC LIMIT 50"
  );
  return NextResponse.json(result.rows);
}
