Plan v2：從 one-shot run 改成 git-backed project（push-to-deploy）

 Context（為什麼改）

 POC 第一版已建好：Next.js + OpenRouter(Vercel AI SDK) + Postgres + MinIO + 本機 Docker，跑一條 runs 的 one-shot 迴路（plan→build→deploy→observe→analyze），build
 階段用 Aider subprocess。

 兩個現實問題促成這次改版：

 1. Aider 不適合 production 的 from-scratch 生成：要 pipx 安裝（已踩到 externally-managed-environment）、observability 差（只有 stdout）、exit code 不可靠、多一個
 Python 依賴。
 2. 真正的 use case 是「使用者寫 product_design.md → 系統生成 → 但使用者可以自己用 Claude Code 接手改 code」。這個「使用者自己改 code」的需求，決定 workspace 不能是
 ephemeral temp 目錄，必須是持久化、git-backed 的 project。平台的 agent 角色從「跟使用者搶著寫 code 的 pair-programmer」變成 scaffolder + deployer + self-healer +
 observer；git 是平台 AI、使用者、使用者的 AI 工具三方的協調層。

 這是 v0 / Bolt / Lovable / Replit-Agent 的形狀：AI scaffold → 人 refine → 平台 build & deploy HEAD → 失敗時 self-heal。

 決策（已與使用者確認）

 - Build agent：丟掉 Aider，改用 Vercel AI SDK generateObject 直接生成檔案清單（{path, content}[]），純 TS、零安裝、每個檔一個事件。
 - Workspace 模型：runs 拆成 projects（持久化、git repo、design doc）+ deployments（每次 build/deploy），events 改 scope 到 project。
 - 編輯管道：git remote 本機接手。平台為每個 project 開一個 bare repo，使用者 git clone 下來、用自己的 Claude Code 改、git push 觸發部署。
 - Push-to-deploy：bare repo 裝 post-receive hook，push 後 hook 回呼平台 /api/projects/[id]/deploy 觸發重新部署 HEAD。
 - Self-heal：單次重試——docker build 失敗時，把錯誤 log 回饋給 LLM → 產出 fix → commit「auto-fix build error」→ 重 build 一次；再失敗就標 failed。
 - OpenHands：留作未來「完全自主建構」（agent 營運公司的北極星），這版不用。

 目標架構

 product_design.md
    │  (plan：reuse planFromSpec → BuildBrief)
    ▼
 scaffold（generateAppFiles）──► 寫檔到 working clone ──► git commit ──► push 到 bare repo
    │
    ▼
 deploy（checkout HEAD → docker build → [失敗則 self-heal 一次] → docker run）──► 穩定 port/URL
    │                                                                          ▲
    ▼                                                                          │
 observe（docker logs + health）► analyze（事件 log → 摘要）                    │
                                                                               │
 使用者 git clone bare repo → 用 Claude Code 改 → git push ──► post-receive hook┘

 持久化 / git 機制（單機 POC，零額外 infra）

 - 每個 project 一個 bare repo：repos/<projectId>.git，作為使用者 clone 的 remote。
 - bare repo 裝 post-receive hook（shell）：push 後 curl -X POST $BASE_URL/api/projects/<id>/deploy，帶上新 commit sha。
 - 本機 path / file:// remote 即可：clone 與 push 都走得通，post-receive hook 在本機 push 也會觸發（已確認）。不需要 git http/ssh server。
 - 每次 deployment 用一次性 checkout：git clone repos/<id>.git build/<deploymentId> && git checkout <sha>，在這個 disposable 目錄 docker build，跑完可清掉。bare repo
 是 single source of truth。
 - port 穩定：每個 project 第一次部署配一個 port，之後重部署沿用同一個 port（停掉舊 container、用同 port 起新的）→ URL 跨部署穩定。ports 表改 keyed by project_id。

 要改的檔案

 Schema（scripts/migrate.mjs 重寫）
 - projects：id, name, design_doc, repo_path, current_deploy_url, current_container_id, current_port, status, analysis, created_at, updated_at
 - deployments：id, project_id, commit_sha, status, deploy_url, container_id, created_at
 - events：run_id → project_id（可加 nullable deployment_id），維持 append-only
 - ports：keyed by project_id

 lib/
 - lib/db.ts：型別改 Project / Deployment / Event，pool 已修 ssl:false。
 - lib/events.ts：emitEvent(projectId, …)、getEvents(projectId)，新增 project/deployment 狀態更新 helper。
 - lib/llm.ts：
   - buildBriefSchema 的 aiderInstructions → buildInstructions。
   - 新增 generateAppFiles(brief) → generateObject schema { files: {path, content}[], dockerfile?: string }。
   - 新增 fixBuildError(files, errorLog) → 回傳要覆蓋的 {path, content}[]（self-heal 用）。
 - lib/git.ts（新）：initBareAndClone、commitAll、push、installPostReceiveHook、checkout(sha, destDir)。用 child_process 包 git，零新依賴。寫檔時做 path 正規化，擋
 ../ path traversal（LLM 產出的路徑要 sanitize）。

 orchestrator/
 - scaffold.ts（取代 build.ts）：generateAppFiles → 寫檔（含子目錄、path 防護）→ 每檔 emit build.file_created → commit + push → 產物 zip 上傳 MinIO（沿用 archiver）。
 - deploy.ts（改寫）：fresh checkout → 確保 Dockerfile（沿用 generateDockerfile 模板 fallback）→ docker build →（失敗：fixBuildError → commit → 重 build 一次）→ 停舊
 container、同 port 起新的 → 更新 project。
 - observe.ts：基本不動，scope 到 deployment。
 - analyze.ts：scope 到 project。
 - createProject.ts（取代 run.ts）：建 project + bare repo + hook → plan → scaffold → 首次 deploy → observe → analyze。
 - deployProject.ts（新）：給 post-receive hook 觸發的重部署（checkout 新 HEAD → deploy → observe → analyze）。

 app/api/
 - projects/route.ts（取代 runs/route.ts）：POST 建 project（name + design_doc），GET 列表。
 - projects/[id]/route.ts：GET 詳情 + events（取代 runs/[id]/events）。
 - projects/[id]/deploy/route.ts（新）：POST，post-receive hook 回呼進來觸發重部署。

 app/（UI）
 - page.tsx：表單改成 name + product_design.md 內容；列表改 projects。
 - projects/[id]/page.tsx（取代 runs/[id]）：顯示 git clone 指令（讓使用者接手）、deploy URL、deployment 歷史、event timeline、analysis。

 文件 / 設定
 - 移除 pip install aider-chat 步驟（不再需要 pipx/aider）。
 - .env.example：OPENROUTER_CODE_MODEL 改由 generateAppFiles 使用；新增/確認 NEXT_PUBLIC_BASE_URL（post-receive hook 回呼用）。

 Verification（端到端）

 1. docker compose up -d → npm run db:migrate（新 schema）→ npm run dev。
 2. 建 project：貼一份 product_design.md（例：「待辦清單 web app，可新增/完成/刪除」）。
 3. 觀察事件：plan.generated → build.file_created×N → deploy.image_built → deploy.completed，拿到穩定 deploy URL，打開確認 app 能用。
 4. 接手編輯流程：照 UI 顯示的指令 git clone <repo_path> → 改一行（例如標題）→ git commit && git push → 確認 post-receive hook 觸發新 deployment、同一個 URL
 更新到新版本。
 5. Self-heal：故意 push 一個會讓 docker build 失敗的 commit（例如壞掉的 package.json）→ 確認系統 fixBuildError 自動 commit 修正並重 build 成功；連兩次失敗則
 deployment 標 failed 且事件有完整錯誤 log。
 6. MinIO console（localhost:9001）確認 build log / source 產物有上傳。

 刻意不做（Phase 2+）

 - Git http/ssh server、多機（單機 POC 用 local path remote）
 - 平台內建 browser IDE/CDE（先靠本機 Claude Code + git remote）
 - OpenHands 全自主建構
 - Nix / Firecracker / MicroVM / K8s / 真 OAuth / 計費