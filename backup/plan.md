Here is Claude's plan:
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 POC：Auto-Company 迴路（Spec → Build → Deploy → Observe）

 Context（為什麼做這個）

 長期願景是一個 all-in-one 平台（開發 / 辦公 / 部署），三層資料都落在自家平台上，最終由一個 agent 來「營運 AI-native company」。真正的產品是那個 agent，CDE / Office / Deploy
 是資料管道——這是「資料引力」主張。

 這個 POC 的目的是用產品練技術，在 1 週內證明一條最小迴路：

 ▎ 使用者丟一份 spec（doc/sheet/ppt/form 的內容）→ agent 讀懂 → code agent 自動把 app 寫出來 → 自動用 Docker 部署 → 全程事件 / log 都收進資料層，供事後分析。

 「全棧端到端」指的是這條邏輯迴路打通，不是 infra 做到位。Nix、Firecracker/MicroVM、K8s、真 Office 編輯器、真 OAuth 一律延後到 Phase 2，POC 用最省事的替身先頂著。

 技術選型（已與使用者確認）

 - Stack：Next.js（UI + API route + 編排同一個 app）
 - LLM：全部走 OpenRouter（OpenAI 相容端點），可換 Kimi / MiniMax / Qwen 等開源模型。不綁 Claude Agent SDK。
 - 編排 agent：Vercel AI SDK（ai + OpenRouter provider）——開源、model-agnostic、Next.js 原生。負責「讀 spec → 產出 build brief」與最後「讀事件 → 產出分析摘要」。
 - Code agent：Aider（開源 CLI、OpenRouter 原生、可 headless --message 腳本化、會吐 diff）。從 Node 用 child_process 呼叫，在 per-run 工作目錄產生程式碼。
   - 備選：OpenHands（更自主、Docker 沙箱內建事件流，但較重）——若 Aider 產出品質不夠再換。
 - 部署：本機 Docker。每個 run 一個 container、配一個 port。多租戶隔離（gVisor/Firecracker）留 Phase 2。
 - 資料層（資料引力的種子）：
   - Postgres（RDB）：存 runs + 事件（append-only event log）。
   - MinIO（Object Store，S3 相容）：存產出的程式碼壓縮檔、build brief、build/run log 檔。
   - Redis（NoSQL）：選用，當 job queue / 快取；POC 可先省略，用 in-process 佇列。
   - Postgres + MinIO + Redis 一起用 docker-compose 起。

 迴路階段（每一階段都 emit 結構化事件）

 所有階段透過一個 emitEvent(runId, type, payload) helper 寫入 Postgres events 表（append-only）。這是事後分析的核心資料集。

 1. Submit（UI 表單）：title + spec 文字（POC 直接貼 doc/sheet/ppt 內容；檔案上傳選用）。建立 run 紀錄。→ run.created
 2. Plan（Vercel AI SDK + OpenRouter）：讀 spec → 產出結構化 build brief（app 類型、stack、功能、檔名清單）。brief 存 Postgres + MinIO。→ plan.generated
 3. Build（Aider）：建立 workspaces/<runId>/，以 brief 當 message 跑 Aider（OpenRouter 模型）。擷取 stdout、產生的檔案、diff。程式碼打包上傳 MinIO。→ build.started /
 build.completed（失敗含錯誤 log）
 4. Deploy（Docker）：確保有 Dockerfile（Aider 生成，或依偵測到的 stack 套模板）→ docker build → docker run -d -p <port>。記錄 URL/port 進 Postgres。→ deploy.started /
 deploy.completed
 5. Observe：把 container 的 docker logs 串成事件、對 URL 做 health check。→ runtime.log / runtime.health
 6. Analyze（Vercel AI SDK）：讀該 run 的完整事件 log → 產出「這個 app 怎麼被造出來的、哪裡卡住、runtime 狀況」摘要。這是「營運公司的 agent」的最小雛形。→ analysis.generated
 7. Dashboard：Next.js 頁面列出所有 run + 單一 run 的事件時間軸 + 部署的 app 連結 + 分析摘要。

 專案結構（新建，greenfield）

 CloudOS/
   docker-compose.yml          # postgres + minio (+ redis 選用)
   .env.example                # OPENROUTER_API_KEY, DB/MinIO 連線, OPENROUTER_MODEL
   app/                        # Next.js (App Router)
     page.tsx                  # 提交 spec 的表單 + run 列表
     runs/[id]/page.tsx        # 單一 run 的事件時間軸 + app 連結 + 分析
     api/runs/route.ts         # POST 建 run，觸發迴路
     api/runs/[id]/events/route.ts  # 讀事件（含 SSE/輪詢給即時 UI）
   lib/
     events.ts                 # emitEvent / 讀事件
     db.ts                     # Postgres client（pg 或 drizzle）
     storage.ts                # MinIO client（@aws-sdk/client-s3，端點指 MinIO）
     llm.ts                    # Vercel AI SDK + OpenRouter provider 設定
   orchestrator/
     run.ts                    # 編排主流程（plan→build→deploy→observe→analyze）
     plan.ts                   # spec → build brief（LLM）
     build.ts                  # 呼叫 Aider（child_process），擷取輸出
     deploy.ts                 # docker build/run，port 管理
     observe.ts                # docker logs 串流 + health check
     analyze.ts                # 事件 log → 摘要（LLM）
   workspaces/                 # 每個 run 的程式碼產出（gitignore）

 ▎ 編排涉及 docker CLI 與 aider，需在能存取 docker socket、且已裝 Aider 的 Node 環境跑。POC 階段 Next.js 的 server 端直接跑即可；若要乾淨，可把 orchestrator/run.ts 拆成獨立 Node
 ▎ worker process。

 需要重用 / 既有工具

 - Aider：pip install aider-chat，aider --yes --no-git --message "<brief>" --model openrouter/<model>（在工作目錄內）。
 - Vercel AI SDK OpenRouter：@openrouter/ai-sdk-provider 或用 createOpenAI({ baseURL: 'https://openrouter.ai/api/v1', apiKey })。
 - MinIO 用 AWS S3 SDK：@aws-sdk/client-s3，endpoint 指向 http://localhost:9000、forcePathStyle: true。

 Verification（端到端怎麼測）

 1. cp .env.example .env，填 OPENROUTER_API_KEY 與要用的 OPENROUTER_MODEL（建議偏 coding 的開源模型，如 Qwen3-Coder / Kimi）。
 2. docker compose up -d（起 Postgres + MinIO），跑一次 DB migration / 建表。
 3. pip install aider-chat 並確認 aider --version 可用；確認 docker CLI 可用。
 4. npm run dev，開 localhost:3000。
 5. 提交一個樣板 spec，例如「一個 todo list web app，可新增/完成/刪除，資料存記憶體即可」。
 6. 觀察：UI 即時看到 plan.generated → build.* → deploy.completed，拿到部署的 URL，打開部署的 app 確認真的能用。
 7. 進 runs/[id] 看完整事件時間軸與分析摘要；進 MinIO console（localhost:9001）確認程式碼壓縮檔有上傳。
 8. 邊界測試：故意給一個模糊/會失敗的 spec，確認 build.completed / deploy.completed 失敗時有把錯誤 log 收進事件、UI 不會掛。

 刻意不做（Phase 2+）

 - Nix / devenv（環境重現一萬次才划算，POC 用 Docker）
 - Firecracker / MicroVM / gVisor（多租戶硬隔離；POC 一個 container 一個 run 夠用）
 - K8s 編排
 - 自 host OnlyOffice/Collabora（POC 直接貼文件內容，未來再接 Google Docs / Graph API）
 - 真 OAuth / 多使用者帳號 / 計費計量

 開放問題（可在實作中再定，非阻塞）

 - 預設 OpenRouter 模型挑哪顆（plan/analyze 用一顆、Aider build 用一顆 coding 模型，可分開設）。
 - Aider 產出不穩時是否升級到 OpenHands。