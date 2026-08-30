# Meeting of Pioneers 开拓者会议

基于实时语音识别的会议纪要工具：浏览器录音 → 后端按句确认 ASR 与声纹 → FunASR 聚类 → 前端展示片段，并可一键切换为段落视图。

## 1. 功能

- 浏览器调用麦克风实时录音，以 16kHz 单声道 Int16 PCM 通过 WebSocket 上传
- 当缓冲超过处理阈值（默认 10s）时，对整段缓冲做一次 ASR（paraformer-zh + fsmn-vad + ct-punc-c，`sentence_timestamp=True`，内部自带 VAD 切句与标点恢复）
- ASR 返回的句子中，结束点距缓冲末尾超过确认阈值（默认 2s）的句子视为**可信段（trusted）**，即确认这句话已经说完
- 每个可信段在确认时调用 cam++ 提取一次 192 维声纹向量并裁剪出缓冲；**文本与声纹一经确认不再重算**，因此比旧逻辑更省算力、结果更稳定
- 新可信段到达时对全部可信段用 FunASR `ClusterBackend`（谱聚类 + 余弦相似度合并，参数与之前一致）做全量重聚类，并把原始簇标签映射为稳定说话人 ID，减少前端标签抖动
- 后端只推送**可信段列表**；段落（paragraph，即同说话人的相邻片段分组）不再由后端计算，改由前端按“同说话人 + 相邻间隔 < `MERGE_GAP_S`”本地分组，并通过按钮在**片段视图 / 段落视图**之间切换
- 说话人 ID 从 1 开始分配；标签直接使用后端下发的 `speaker_id` 拼接「说话人」显示（如 `说话人1`、`说话人2`），不做额外加工；文本与标签均为只读展示
- **多页面 + 会议管理**：大气现代的暖橙风格首页，可新建会议记录、查看/管理已保存的会议
- **保存到磁盘**：会议记录以 pickle 单文件保存（片段文本、时间戳、说话人标签与声纹向量），不保留原始音频
- **从末尾继续记录**：从首页「继续记录」进入，自动恢复已有文本、声纹与聚类状态，新录音的时间戳无缝衔接
- **一键导出**：会议记录支持导出 Markdown 或 JSON 两种格式
- **说话人声纹库**：可为每个说话人保存**多条声纹特征向量**；新建说话人支持**现场录音**（浏览器采集 PCM，后端 cam++ 提取 192 维声纹）或**从已保存会议中选取一条/多条 segment**（直接复用记录中的声纹向量）
- **过短语音提示**：录音或片段时长低于配置的 `MIN_SPEAKER_AUDIO_S`（默认 5 秒，代码中是参数而非写死）时，前端会明确标记「语音过短，声纹特征可能不准确」，但仍可保存
- **会议参与者标注**：会议页可从声纹库勾选一个或多个说话人作为「会议参与者」，并可修改匹配阈值（默认 0.3）；后端对每个 segment 先与参与者全部声纹做余弦相似度匹配，超过阈值直接标注为参与者姓名，未匹配的才进入 FunASR 聚类并分配「未知说话人1 / 未知说话人2 …」（未选择参与者时保持「说话人N」）
- **热词库**：可为专有名词、人名、产品名等建立热词库；会议页可勾选一个或多个热词库，
  识别时把热词注入 SeACo-Paraformer 的 `hotword` 参数（空格分隔，同一会议最多 200 个），
  提升热词的召回率与准确率

## 2. 项目结构

```
backend/                 FastAPI 后端
  app/
    main.py              WebSocket 入口（/ws/audio）与健康检查
    buffer.py            线程安全音频缓冲 + 会话全量音频存储
    processor.py         后台处理线程：整段 ASR 切句 → 按句确认可信段 → 声纹 + 聚类 → 推送片段
    models.py            paraformer+fsmn-vad+punc / cam++ / ClusterBackend 管理
    config.py            阈值、聚类与模型路径配置
    speaker_store.py     说话人声纹库持久化（每条向量含来源/时长/过短标记）
    hotword_store.py     热词库持久化（名称 + 热词列表，去重/上限 200）
frontend/                Vue 3 + Vite 前端
  src/router/            多页面路由（首页 / 会议页）
  src/pages/             HomePage（会议管理）、MeetingPage（实时记录）、
                         SpeakersPage（说话人管理）、SpeakerNewPage（新建说话人）、
                         HotwordsPage（热词库管理）、HotwordNewPage（新建热词库）
  src/api/               会议 REST API 与 WebSocket 客户端
  src/audio/             麦克风采集与 16k 降采样（AudioWorklet）
  src/speaker/           说话人展示标签与颜色
example/                 示例音频与离线测试脚本
```

## 3. 环境准备

### 3.1 后端环境
> [!CAUTION]
> 使用[uv](https://docs.astral.sh/uv/)管理后端python环境
> 首次使用请安装`uv`
> MacOS / Linux: `curl -LsSf https://astral.sh/uv/install.sh | sh`
> Windows: `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`

```bash
cd backend
uv sync
```

模型首次运行会自动下载（paraformer-zh、ct-punc-c、cam++，共约 1GB+），
也可以先跑一次 `cd backend && uv run example/test_stt.py` 离线验证模型是否可用。
后端会自动复用 `~/.cache/modelscope/hub/models` 下的本地模型缓存。

### 3.2 前端环境
> [!CAUTION]
> 使用[pnpm](https://pnpm.io/zh/)管理后端python环境
> 首次使用请运行 `cd frontend && corepackage enable` 安装 `pnpm`

```bash
cd frontend
pnpm install
```

## 4. 运行

启动后端（默认 8000 端口；启动时会自动预加载模型，首次需要下载约 1GB+）：

```bash
cd backend
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

在不启动前端的情况下测试后端接口：

```bash
cd backend
uv run example/stream_test.py
```

常用环境变量：

- `VAD_THRESHOLD_S`：处理阈值，缓冲达到该时长触发一轮 ASR（默认 10）
- `REC_THRESHOLD_S`：确认阈值，句子结束距缓冲末尾至少该时长才可信（默认 2）
- `MERGE_GAP_S`：同说话人相邻段合并的最大间隔（默认 2）
- `FINAL_DISCARD_S`：收尾时缓冲剩余少于该时长直接丢弃（默认 1）
- `CLUSTER_MERGE_THR`：ClusterBackend 余弦相似度合并阈值（默认 0.78）
- `MEETINGS_DIR`：会议记录保存目录（默认 `backend/meetings`，已加入 .gitignore）
- `SPEAKERS_DIR`：说话人声纹库保存目录（默认 `backend/speakers`，已加入 .gitignore）
- `HOTWORDS_DIR`：热词库保存目录（默认 `backend/hotwords`，已加入 .gitignore）
- `MIN_SPEAKER_AUDIO_S`：说话人录音/片段低于该时长（秒）时提示声纹可能不准确（默认 5）
- `SPK_MATCH_THRESHOLD`：会议参与者声纹匹配的默认余弦相似度阈值（默认 0.3，前端可改）
- `ASR_MODEL` / `FSMN_VAD_MODEL` / `PUNC_MODEL` / `SPK_MODEL`：覆盖模型名或本地路径

启动前端：

```bash
cd frontend
pnpm run dev
```

浏览器打开 `http://localhost:5173`：
- 首页可**新建会议记录**、查看已保存的会议、**继续记录**、导出或删除；
- 首页/顶栏可进入**说话人声纹库**：新建说话人（现场录音或从会议片段导入）与管理说话人；
- 进入会议页后点击「开始录音」并允许麦克风权限，说话后停顿 2 秒以上即可生成片段；
- 录音前可点击「参与者」从声纹库勾选会议参与者并调整匹配阈值，应用后会自动重连并按新配置重算标签；
- 录音前也可点击「热词库」从热词库勾选一个或多个热词库，应用后会自动重连，识别时优先输出热词；
- 默认显示片段视图，可点击「段落视图」按说话人把相邻片段合并展示；
- 录音过程中可随时「保存会议」，停止录音时后端会自动保存。

> 说明：后端不保存原始音频；每个会议目录下只有一个 `meeting.pkl`，
> 仅含片段文本、时间戳、说话人标签与声纹向量。

## 5. WebSocket 协议

连接：`ws://localhost:8000/ws/audio?vad_threshold=10&rec_threshold=2`
可选参数：`participants=<说话人id,逗号分隔>&spk_threshold=0.3`（会议参与者与匹配阈值；
未传时回退到会议已保存的设置）；`hotwords=<热词库id,逗号分隔>`（会议热词库，未传时同样回退到已保存设置）

- 客户端 → 服务端：二进制数据，16kHz 单声道 Int16 小端 PCM，分块发送
- 客户端 → 服务端：文本 `{"type": "stop"}` 请求收尾（处理剩余音频、自动保存、推送最终 transcript 后关闭）
- 服务端 → 客户端：JSON 文本

```json
{ "type": "ready", "session_id": "...", "sample_rate": 16000,
  "vad_threshold_s": 10.0, "rec_threshold_s": 2.0, "merge_gap_s": 2.0,
  "meeting_id": "...", "resumed": false, "title": "周会",
  "participant_ids": ["..."], "participants": [{"id": "...", "name": "张三"}],
  "spk_threshold": 0.3, "min_speaker_audio_s": 5.0,
}
{ "type": "transcript", "version": 3,
  "segments": [ { "id": 1, "speaker_id": 1, "speaker_name": "张三",
      "start_ms": 0, "end_ms": 1200, "text": "今天天气不错。" },
    { "id": 2, "speaker_id": 2, "speaker_name": "未知说话人1",
      "start_ms": 1800, "end_ms": 3200, "text": "确实，适合出去走走。" } ] }
{ "type": "state", "buffered_ms": 3100 }
{ "type": "closed" }
```

`transcript` 是完整快照：聚类结果每次变化都会整体推送可信段列表，
前端用片段 id 作为渲染 key；
段落视图由前端按“同说话人 + 相邻间隔小于 `merge_gap_s`”本地分组生成。

### 5.1 会议记录管理 API

- `GET /api/meetings`：列出已保存的会议
- `GET /api/meetings/{id}`：会议详情（含已保存的参与者、热词库与匹配阈值）
- `GET /api/meetings/{id}/segments`：会议片段摘要（不含声纹，供导入说话人时选择）
- `POST /api/meetings`：新建会议记录（`{"title": "..."}`）
- `POST /api/meetings/{id}/save`：把当前直播状态保存到磁盘
- `GET /api/meetings/{id}/export?format=md|json`：导出会议记录
- `DELETE /api/meetings/{id}`：删除会议记录

续记：WebSocket 连接时携带 `meeting_id`（与可选 `title`），后端自动加载该会议
已保存的可信段文本与声纹向量、聚类结果；
`ready` 中 `resumed=true`；新录音从最后一个已确认片段的末尾继续，
全局时间戳无缝衔接。保存的会议状态按 `<MEETINGS_DIR>/<meeting_id>/` 存储
（`meeting.pkl`）。

### 5.2 说话人声纹库 API

- `GET /api/speakers`：列出所有说话人（含每条声纹的来源、时长与过短标记）
- `POST /api/speakers`：新建说话人（`{"name": "张三"}`）
- `PATCH /api/speakers/{id}`：重命名说话人（`{"name": "..."}`）
- `DELETE /api/speakers/{id}`：删除说话人及其全部声纹
- `POST /api/speakers/{id}/vectors/record`：现场录音上传（请求体为 16kHz 单声道
  Int16 小端 PCM），后端提取声纹向量；返回向量元数据与 `min_audio_s`
- `POST /api/speakers/{id}/vectors/meeting`：从会议导入声纹
  （`{"meeting_id": "...", "segment_ids": [1, 2, 3]}`），复用记录中的声纹向量
- `DELETE /api/speakers/{id}/vectors/{vector_id}`：删除某条声纹

每条声纹向量的 `short` 字段表示时长低于 `MIN_SPEAKER_AUDIO_S`（默认 5 秒），
此时前端会展示「语音过短，声纹特征可能不准确」的警告标识。

### 5.3 热词库 API

- `GET /api/hotwords`：列出所有热词库（含热词列表与数量）
- `POST /api/hotwords`：新建热词库（`{"name": "产品术语", "words": ["大模型", "多模态"]}`）
- `PATCH /api/hotwords/{id}`：更新名称与热词列表（字段均可省略，`{"name": "...", "words": [...]}`）
- `DELETE /api/hotwords/{id}`：删除热词库

热词自动去重并忽略空串；会议 WebSocket 连接携带 `hotwords=<库id,逗号分隔>` 时，
会把选中库的热词合并（最多 200 个）注入 ASR，`ready` 消息返回 `hotword_ids` 与
`hotwords`（库 id / 名称 / 热词数量）供前端展示。
