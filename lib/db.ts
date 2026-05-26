import { Pool } from "pg";

let pool: Pool | null = null;

export function getDb(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.POSTGRES_URL, ssl: false });
  }
  return pool;
}

export type ProjectStatus = "pending" | "planning" | "scaffolding" | "deploying" | "running" | "degraded" | "failed";
export type DeploymentStatus = "pending" | "building" | "running" | "failed";

export interface Project {
  id: string;
  name: string;
  design_doc: string;
  brief: Record<string, unknown> | null;
  repo_path: string | null;
  status: ProjectStatus;
  current_deploy_url: string | null;
  current_container_id: string | null;
  current_port: number | null;
  analysis: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface Deployment {
  id: string;
  project_id: string;
  commit_sha: string | null;
  status: DeploymentStatus;
  deploy_url: string | null;
  container_id: string | null;
  created_at: Date;
}

export interface Event {
  id: number;
  project_id: string;
  deployment_id: string | null;
  type: string;
  payload: Record<string, unknown>;
  created_at: Date;
}
