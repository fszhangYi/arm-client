# 客户端案例包索引

与服务端 GUI / API 并列使用的**本机资源包**。命名带 `_client` 仅避免与服务端内置 id 冲突；资料由客户端目录自带。

| 案例 | 路径 | 模型来源 | 一键脚本 | 样例视频 |
|------|------|----------|----------|----------|
| Elite EC616 | `elite_ec616/` | 包内 `models/ec616/`（URDF+STL+AG95） | `tools/_ec616_api_repro.py` | `ec616_playback.mp4` |
| CS66 client | `cs66_client/` | 包内 `models/cs66/`（URDF+臂体+EFG 七件） | `tools/_cs66_client_api_repro.py` | `cs66_client_playback.mp4` |
| EC616 R4 HIL | `../hil/ec616_r4/` | 用内置 `elite_ec616` + 固定 scene | `tools/_r4_hil_smoke.py` / `POST /api/ec616/hil-run` | — |

## 通用前置

1. 启动 `arm` 服务：`http://127.0.0.1:7050`
2. 案例内 `robot.yaml` 使用**相对本包**的 `models/...` 路径（随仓克隆即可用；planner 加载时解析为绝对路径）
3. 推荐：`POST /api/runtime/load-case` 或 `POST /api/runtime/profiles`（`from_path`）→ 规划 → `POST /api/plan/last/video`

验收：`preview_fk` / 工具 `mesh_summary.urls` 应为 `/api/runtime/assets/...`，而不是服务端 `/models/cs66/...`（`cs66_client`）。
