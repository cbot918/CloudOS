import { createOpenAI } from "@ai-sdk/openai";
import { generateText } from "ai";
import { z } from "zod";

function getOpenRouter() {
  return createOpenAI({
    baseURL: "https://openrouter.ai/api/v1",
    apiKey: process.env.OPENROUTER_API_KEY ?? "",
  });
}

export const buildBriefSchema = z.object({
  appType: z.string().describe("Type of app, e.g. 'static website', 'Node.js API', 'Python Flask app'"),
  stack: z.string().describe("Primary technology stack, e.g. 'HTML/CSS/JS', 'Node.js + Express'"),
  features: z.array(z.string()).describe("List of features the app should have"),
  entryFile: z.string().describe("Main entry file, e.g. 'index.html', 'server.js', 'app.py'"),
  port: z.number().describe("Port the app listens on, e.g. 3000, 5000, 8080"),
  dockerBaseImage: z.string().describe("Docker base image, e.g. 'node:20-alpine', 'python:3.12-slim', 'nginx:alpine'"),
  buildInstructions: z.union([z.string(), z.record(z.unknown()), z.array(z.unknown())])
    .transform(v => typeof v === "string" ? v : JSON.stringify(v, null, 2))
    .describe("List every file that must be created and describe its content. Do NOT use CLI commands. Each entry should say what to put IN the file."),
});

export type BuildBrief = z.infer<typeof buildBriefSchema>;

export const generatedFilesSchema = z.object({
  files: z.array(z.object({
    path: z.string().describe("relative path, e.g. 'server.js' or 'src/app.py'. Must not contain '..'"),
    content: z.string().describe("complete file content"),
  })).describe("all files needed to build and run the app, including a Dockerfile"),
});

export type GeneratedFiles = z.infer<typeof generatedFilesSchema>;

export async function planFromSpec(spec: string, name: string): Promise<BuildBrief> {
  const openrouter = getOpenRouter();
  const model = openrouter(process.env.OPENROUTER_PLAN_MODEL ?? "qwen/qwen-2.5-72b-instruct");

  const { text } = await generateText({
    model,
    abortSignal: AbortSignal.timeout(60_000),
    prompt: `You are a software architect. A user wants to build: "${name}"

Design doc:
${spec}

Produce a build brief as a JSON object. Keep scope minimal — deliverable in minutes. The app must be self-contained and runnable as a Docker container.

Return ONLY a JSON object with these exact fields:
{
  "appType": "Type of app, e.g. 'static website', 'Node.js API', 'React SPA'",
  "stack": "Primary technology stack, e.g. 'React + Vite', 'Node.js + Express'",
  "features": ["feature 1", "feature 2"],
  "entryFile": "Main entry file, e.g. 'index.html', 'server.js'",
  "port": 3000,
  "dockerBaseImage": "Docker base image, e.g. 'node:20-alpine', 'nginx:alpine'",
  "buildInstructions": "For each file needed: list its path and describe exactly what content to put in it. Do NOT use CLI commands like 'npm create'. Include package.json, config files, source files, and Dockerfile."
}`,
  });

  const raw = extractJson(text) as Record<string, unknown>;
  return buildBriefSchema.parse(raw);
}

// Extract JSON from a model response that may include markdown fences or prose.
// Uses brace-counting to find the outermost {} so inner braces (CSS, JS) don't confuse it.
function extractJson(text: string): unknown {
  // 1. Try markdown code fence
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) {
    try { return JSON.parse(fenced[1].trim()); } catch { /* fall through */ }
  }

  // 2. Brace-count scan to find the outermost JSON object
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) { escape = false; continue; }
    if (ch === "\\" && inString) { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;

    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start !== -1) {
        try { return JSON.parse(text.slice(start, i + 1)); } catch { /* try next */ }
        start = -1;
      }
    }
  }

  throw new Error(`No valid JSON found in model response. Preview: ${text.slice(0, 200)}`);
}

// If content is wrapped in a single ``` fence, return the body; otherwise return as-is.
function stripWrappingFence(content: string): string {
  const trimmed = content.trim();
  const m = trimmed.match(/^```[\w.\-+]*\n([\s\S]*?)\n?```$/);
  return m ? m[1] : content;
}

// Strip markdown decoration from a line and return the path, or null if not path-like.
function extractPath(line: string): string | null {
  let s = line.trim()
    .replace(/^#+\s*/, "")       // ## heading
    .replace(/^\d+[.)]\s*/, "")  // "1." or "1)"
    .replace(/^[-*]\s+/, "")     // bullet
    .replace(/^FILE:\s*/i, "")   // "FILE:" label
    .replace(/[*`]/g, "")        // bold/italic/backtick markers
    .replace(/:$/, "")           // trailing colon
    .trim();
  // Valid: no whitespace, reasonable length, looks like a filename (has . or / OR is a single word like Dockerfile)
  if (s.length > 0 && s.length < 200 && !/\s/.test(s) && (/[./]/.test(s) || /^[A-Za-z][A-Za-z0-9_.-]*$/.test(s))) return s;
  return null;
}

// Parse files from model response. Handles all common LLM output formats robustly.
function parseFileBlocks(text: string): GeneratedFiles["files"] {
  // Pass 1: explicit ### FILE: path ... ### END FILE delimiter
  // Strips any wrapping code fence from the captured content.
  {
    const files: GeneratedFiles["files"] = [];
    const re = /### FILE:\s*(.+?)\n([\s\S]*?)### END FILE/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      files.push({ path: m[1].trim(), content: stripWrappingFence(m[2]) });
    }
    if (files.length > 0) return files;
  }

  // Pass 2: pair each fenced code block with the nearest preceding path-like label.
  // Handles: **path**, ## path, 1. **path**, `path`, "### `path`", etc. with or without blank lines.
  {
    const files: GeneratedFiles["files"] = [];
    const fenceRe = /```[\w.\-+]*\n([\s\S]*?)```/g;
    let m: RegExpExecArray | null;
    let lastFenceEnd = 0;
    while ((m = fenceRe.exec(text)) !== null) {
      const between = text.slice(lastFenceEnd, m.index);
      const lines = between.split("\n").filter(l => l.trim() !== "");
      const label = lines.length > 0 ? extractPath(lines[lines.length - 1]) : null;
      if (label) files.push({ path: label, content: m[1] });
      lastFenceEnd = fenceRe.lastIndex;
    }
    if (files.length > 0) return files;
  }

  return [];
}

export async function generateAppFiles(brief: BuildBrief): Promise<GeneratedFiles> {
  const openrouter = getOpenRouter();
  const model = openrouter(process.env.OPENROUTER_CODE_MODEL ?? "qwen/qwen-2.5-coder-32b-instruct");

  const { text } = await generateText({
    model,
    abortSignal: AbortSignal.timeout(120_000),
    prompt: `You are a senior developer. Generate a complete, working, self-contained web application.

App type: ${brief.appType}
Stack: ${brief.stack}
Features:
${brief.features.map((f) => `- ${f}`).join("\n")}

Entry file: ${brief.entryFile}
Port: ${brief.port}
Docker base image: ${brief.dockerBaseImage}

Instructions: ${brief.buildInstructions}

IMPORTANT: You must generate ALL files yourself — do NOT reference CLI commands like "npm create" or "vite". Every file must be created with its complete content. For a ${brief.stack} app this typically includes: package.json, any config files (vite.config, tsconfig, etc.), all source files, and a Dockerfile.

Output EVERY file using this exact format — no JSON, no markdown explanation:

### FILE: relative/path/to/file
<complete file content here>
### END FILE

Rules:
- Include ALL files from scratch: source code, package.json, config files, AND a Dockerfile
- The Dockerfile must expose port ${brief.port} and start the app
- For front-end/SPA apps (React/Vue/Vite): use a multi-stage Dockerfile EXACTLY like this (replace PORT with the actual port number):
    FROM node:20 AS build
    WORKDIR /app
    COPY package*.json ./
    RUN npm install
    COPY . .
    RUN npm run build
    FROM nginx:alpine
    COPY --from=build /app/dist /usr/share/nginx/html
    RUN sed -i 's/listen[[:space:]]*80;/listen PORT;/g' /etc/nginx/conf.d/default.conf
    EXPOSE PORT
  NEVER use "npm run dev", "vite" (dev mode), or any dev server as the CMD — it binds to 127.0.0.1 and will be unreachable from outside the container
- Dockerfile COPY: use "COPY package*.json ./" — do NOT list package-lock.json, yarn.lock, or pnpm-lock.yaml explicitly (they are not generated, so the build will fail if you reference them)
- Dockerfile RUN: use "RUN npm install" — do NOT use "npm ci" (npm ci requires a lockfile that we do not generate)
- Code must be complete, correct, no placeholders, no TODOs
- File paths: relative, no leading slash, no '..' components`,
  });

  const files = parseFileBlocks(text);
  if (files.length === 0) {
    console.error("[generateAppFiles] no file blocks found. Full response:\n", text.slice(0, 2000));
    throw new Error("Model did not produce any ### FILE: blocks");
  }
  return { files };
}

export async function fixBuildError(
  brief: BuildBrief,
  failedFiles: string[],
  buildErrorLog: string
): Promise<GeneratedFiles["files"]> {
  const openrouter = getOpenRouter();
  const model = openrouter(process.env.OPENROUTER_CODE_MODEL ?? "qwen/qwen-2.5-coder-32b-instruct");

  const { text } = await generateText({
    model,
    abortSignal: AbortSignal.timeout(120_000),
    prompt: `A Docker build failed for a ${brief.stack} application. Fix the error.

Files in the project:
${failedFiles.map((f) => `- ${f}`).join("\n")}

Build error:
${buildErrorLog.slice(-3000)}

Output ONLY the files that need to be fixed using this format:

### FILE: relative/path
<corrected file content>
### END FILE`,
  });

  return parseFileBlocks(text);
}

export async function analyzeLogs(
  name: string,
  events: { type: string; payload: Record<string, unknown>; created_at: Date }[]
): Promise<string> {
  const openrouter = getOpenRouter();
  const model = openrouter(process.env.OPENROUTER_PLAN_MODEL ?? "qwen/qwen-2.5-72b-instruct");

  const eventSummary = events
    .map((e) => `[${e.type}] ${JSON.stringify(e.payload).slice(0, 300)}`)
    .join("\n");

  const { text } = await generateText({
    model,
    prompt: `You are an AI company analyst. An automated system built and deployed "${name}".
Event log:
${eventSummary}

Write a concise analysis (3-5 bullet points):
- What was built and whether it succeeded
- Any errors or issues encountered
- Key decisions the system made
- Runtime health status`,
  });

  return text;
}
