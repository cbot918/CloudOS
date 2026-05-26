"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { use } from "react";
import Link from "next/link";

interface Event {
  id: number;
  type: string;
  payload: Record<string, unknown>;
  deployment_id: string | null;
  created_at: string;
}

interface Deployment {
  id: string;
  commit_sha: string | null;
  status: string;
  deploy_url: string | null;
  created_at: string;
}

interface Project {
  id: string;
  name: string;
  status: string;
  repo_path: string | null;
  current_deploy_url: string | null;
  analysis: string | null;
  brief: { appType: string; stack: string; features: string[] } | null;
  created_at: string;
}

const ACTIVE = new Set(["pending", "planning", "scaffolding", "deploying"]);

function DockerTerminal({ projectId }: { projectId: string }) {
  const [lines, setLines] = useState<string[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const es = new EventSource(`/api/projects/${projectId}/logs/stream`);
    es.onmessage = (e) => {
      const line = JSON.parse(e.data) as string;
      setLines((prev) => {
        const next = [...prev, line];
        return next.length > 1000 ? next.slice(next.length - 1000) : next;
      });
    };
    return () => es.close();
  }, [projectId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [lines]);

  return (
    <div className="bg-black border border-gray-700 rounded overflow-hidden">
      <div className="px-3 py-1.5 bg-gray-900 border-b border-gray-700 flex items-center gap-2">
        <span className="w-2.5 h-2.5 rounded-full bg-red-500" />
        <span className="w-2.5 h-2.5 rounded-full bg-yellow-500" />
        <span className="w-2.5 h-2.5 rounded-full bg-green-500" />
        <span className="text-gray-500 text-xs ml-2 font-mono">docker output</span>
      </div>
      <div className="h-72 overflow-y-auto p-3 font-mono text-xs leading-5">
        {lines.length === 0 && (
          <span className="text-gray-600">Waiting for build to start…</span>
        )}
        {lines.map((line, i) => (
          <div
            key={i}
            className={line.startsWith("$") ? "text-green-400" : "text-gray-300"}
          >
            {line}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

function EventCard({ event }: { event: Event }) {
  const [open, setOpen] = useState(false);
  const isError = event.type.includes("failed");
  const isTest = event.type.startsWith("test.");
  return (
    <div className={`border rounded px-3 py-2 text-sm ${
      isError ? "border-red-800 bg-red-950/20"
      : isTest ? "border-yellow-800 bg-yellow-950/20"
      : "border-gray-800 bg-gray-900"
    }`}>
      <div className="flex items-center gap-2 cursor-pointer select-none" onClick={() => setOpen(!open)}>
        <span className={`font-bold ${isError ? "text-red-400" : isTest ? "text-yellow-300" : "text-blue-300"}`}>{event.type}</span>
        {event.deployment_id && (
          <span className="text-gray-600 text-xs">[deploy]</span>
        )}
        <span className="text-gray-500 text-xs ml-auto">{new Date(event.created_at).toLocaleTimeString()}</span>
      </div>
      {open && (
        <pre className="mt-2 text-xs text-gray-400 overflow-x-auto whitespace-pre-wrap">
          {JSON.stringify(event.payload, null, 2)}
        </pre>
      )}
    </div>
  );
}

export default function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [data, setData] = useState<{ project: Project; events: Event[]; deployments: Deployment[] } | null>(null);

  const fetchData = useCallback(async () => {
    const res = await fetch(`/api/projects/${id}`);
    if (res.ok) setData(await res.json());
  }, [id]);

  useEffect(() => {
    fetchData();
    const iv = setInterval(fetchData, 2000);
    return () => clearInterval(iv);
  }, [fetchData]);

  if (!data) return <p className="text-gray-500">Loading...</p>;
  const { project, events, deployments } = data;
  const isActive = ACTIVE.has(project.status);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3 flex-wrap">
        <Link href="/" className="text-gray-500 hover:text-gray-300 text-sm">← back</Link>
        <h1 className="text-xl font-bold text-white">{project.name}</h1>
        <span className={`text-xs font-bold px-2 py-0.5 rounded ${
          project.status === "failed" ? "bg-red-900 text-red-300"
          : project.status === "degraded" ? "bg-orange-900 text-orange-300"
          : project.status === "running" ? "bg-green-900 text-green-300"
          : "bg-blue-900 text-blue-300"
        }`}>
          {project.status}{isActive ? " …" : ""}
        </span>
      </div>

      {/* Deploy URL */}
      {project.current_deploy_url && (
        <div className="bg-green-950/40 border border-green-800 rounded px-4 py-3">
          <p className="text-xs text-green-400 font-bold mb-1">Live App</p>
          <a href={project.current_deploy_url} target="_blank" rel="noopener noreferrer"
             className="text-green-300 hover:underline text-sm font-mono">
            {project.current_deploy_url}
          </a>
        </div>
      )}

      {/* Git clone command */}
      {project.repo_path && (
        <div className="bg-gray-900 border border-gray-700 rounded px-4 py-3">
          <p className="text-xs text-yellow-400 font-bold mb-2">Edit with your own Claude Code</p>
          <p className="text-xs text-gray-500 mb-2">Clone → edit → push. Each push triggers a redeploy.</p>
          <code className="text-xs text-gray-300 block bg-gray-800 rounded px-3 py-2 select-all">
            git clone {project.repo_path}
          </code>
        </div>
      )}

      {/* Build brief */}
      {project.brief && (
        <div className="bg-gray-900 border border-gray-800 rounded px-4 py-3 text-sm space-y-1">
          <p className="text-gray-400 font-bold text-xs mb-2">Build Brief</p>
          <p><span className="text-gray-500">type:</span> <span className="text-white">{project.brief.appType}</span></p>
          <p><span className="text-gray-500">stack:</span> <span className="text-white">{project.brief.stack}</span></p>
          <ul className="list-disc list-inside ml-2 text-gray-300">
            {project.brief.features.map((f, i) => <li key={i}>{f}</li>)}
          </ul>
        </div>
      )}

      {/* Docker terminal */}
      <div>
        <p className="text-xs text-gray-500 font-bold mb-2">Docker Output</p>
        <DockerTerminal projectId={id} />
      </div>

      {/* Deployments */}
      {deployments.length > 0 && (
        <div>
          <p className="text-xs text-gray-500 font-bold mb-2">Deployments ({deployments.length})</p>
          <div className="space-y-1">
            {deployments.map((d) => (
              <div key={d.id} className="flex items-center gap-3 bg-gray-900 border border-gray-800 rounded px-3 py-2 text-xs font-mono">
                <span className={`font-bold ${d.status === "running" ? "text-green-400" : d.status === "failed" ? "text-red-400" : "text-yellow-400"}`}>
                  {d.status}
                </span>
                <span className="text-gray-500 truncate">{d.commit_sha?.slice(0, 8) ?? "—"}</span>
                {d.deploy_url && <a href={d.deploy_url} target="_blank" rel="noopener noreferrer" className="text-green-400 hover:underline">{d.deploy_url}</a>}
                <span className="text-gray-600 ml-auto">{new Date(d.created_at).toLocaleTimeString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Analysis */}
      {project.analysis && (
        <div className="bg-gray-900 border border-gray-700 rounded px-4 py-3">
          <p className="text-xs text-yellow-400 font-bold mb-2">AI Analysis</p>
          <p className="text-gray-300 text-sm whitespace-pre-line">{project.analysis}</p>
        </div>
      )}

      {/* Events */}
      <div>
        <p className="text-xs text-gray-500 font-bold mb-2">Event Log ({events.length}) — click to expand</p>
        <div className="space-y-1">
          {events.map((e) => <EventCard key={e.id} event={e} />)}
          {events.length === 0 && <p className="text-gray-600 text-sm">No events yet.</p>}
        </div>
      </div>
    </div>
  );
}
