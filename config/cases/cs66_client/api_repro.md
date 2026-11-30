# CS66 client pack — API 复现（本地全量模型）

与 `elite_ec616` 并列。命名 `cs66_client` **仅避免与服务端同名冲突**；  
本包自带 URDF/STL（臂体 + KWR75 + EFG-C65.v3 + 七件指尖套件），**不依赖** 服务端 `/models/cs66`。

前置：`arm` 服务 `:7050`；本机路径  
`arm-client/config/cases/cs66_client/models/cs66/` 完整。

## 流程

| 步骤 | 方法 | 路径 |
|------|------|------|
| 1 | POST | `/api/runtime/profiles`（`id=cs66_client`, `from_path`→`robot.yaml`, `activate`） |
| 1b | POST | `/api/runtime/load-case` `{ "path": "<本目录>" }` |
| 2 | PUT | `/api/model/tool`（`mesh_paths` 指向本包七件 STL） |
| 3 | PUT | `/api/scene?persist=false` |
| 4 | POST | `/api/model/fk` · `preview_fk`（`urdf` 应为 `/api/runtime/assets/...`） |
| 5 | POST | `/api/plan/run` |
| 6 | GET | `/api/plan/last/trajectory` |
| 7 | POST | `/api/plan/last/video` → `cs66_client_playback.mp4` |

```text
python tools/_cs66_client_api_repro.py
```

验收要点：工具 `mesh_summary.urls` 均含 `/api/runtime/assets/`；预览 `urdf` 不为 `/models/cs66/...`。
