"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";

interface Project {
  id: string;
  name: string;
  status: string;
  current_deploy_url: string | null;
  created_at: string;
}

const STATUS_COLOR: Record<string, string> = {
  pending: "text-gray-400",
  planning: "text-yellow-400",
  scaffolding: "text-blue-400",
  deploying: "text-purple-400",
  running: "text-green-400",
  degraded: "text-orange-400",
  failed: "text-red-400",
};

const ACTIVE = new Set(["pending", "planning", "scaffolding", "deploying"]);


export default function Home() {
  const [name, setName] = useState("");
  const [designDoc, setDesignDoc] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const fetchProjects = useCallback(async () => {
    const res = await fetch("/api/projects");
    if (res.ok) setProjects(await res.json());
  }, []);

  useEffect(() => {
    fetchProjects();
    const id = setInterval(fetchProjects, 3000);
    return () => clearInterval(id);
  }, [fetchProjects]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, design_doc: designDoc }),
    });
    if (res.ok) {
      setName("");
      setDesignDoc("");
      await fetchProjects();
    }
    setSubmitting(false);
  }

  return (
    <div className="space-y-10">
      <section>
        <h1 className="text-2xl font-bold mb-1 text-white">New Project</h1>
        <p className="text-gray-500 text-sm mb-4">
          Paste your <code className="text-gray-400">product_design.md</code> — the agent will scaffold, build, and deploy it automatically.
        </p>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="block text-sm text-gray-400 mb-1">Project name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Todo List App"
              required
              className="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white focus:outline-none focus:border-blue-500"
            />
          </div>
          <div>
            <label className="block text-sm text-gray-400 mb-1">Design doc / product spec</label>
            <textarea
              value={designDoc}
              onChange={(e) => setDesignDoc(e.target.value)}
              rows={10}
              placeholder="Describe what you want to build. Be specific about features, behavior, and constraints. The more detail, the better the generated app..."
              required
              className="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white focus:outline-none focus:border-blue-500 resize-y"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-6 py-2 rounded font-bold transition-colors"
          >
            {submitting ? "Creating..." : "Create & Deploy"}
          </button>
        </form>
      </section>

      <section>
        <h2 className="text-lg font-bold mb-3 text-gray-300">Projects</h2>
        {projects.length === 0 ? (
          <p className="text-gray-500 text-sm">No projects yet.</p>
        ) : (
          <div className="space-y-2">
            {projects.map((p) => (
              <Link
                key={p.id}
                href={`/projects/${p.id}`}
                className="flex items-center gap-4 bg-gray-900 border border-gray-800 rounded px-4 py-3 hover:border-gray-600 transition-colors"
              >
                <span className="text-gray-600 text-xs font-mono shrink-0 w-20">{p.id.slice(0, 8)}</span>
                <span className={`text-xs font-bold w-24 shrink-0 ${STATUS_COLOR[p.status] ?? "text-gray-400"}`}>
                  {p.status}{ACTIVE.has(p.status) ? " …" : ""}
                </span>
                <span className="flex-1 text-white truncate">{p.name}</span>
                {p.current_deploy_url && (
                  <span className="text-green-400 text-xs shrink-0">{p.current_deploy_url}</span>
                )}
                <span className="text-gray-600 text-xs shrink-0">
                  {new Date(p.created_at).toLocaleTimeString()}
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
