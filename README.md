# Arm Client

同级于 [`arm`](../arm) 的 **目标 API 验证控制台**：用与 Arm Planner 相同的 FastAPI + 静态 UI 架构，对 `http://127.0.0.1:7050` 上全部 HTTP API 做有序冒烟与 OpenAPI 覆盖对照。

文档目录 [`docs/`](docs/)：

- [产品化计划](docs/产品化计划.md) · [易用性改善计划](docs/易用性改善计划.md)
- [案例包索引](docs/cases.md)（权威内容仍在 `config/cases/README.md`）

## 5 步上手（GUI）

1. 先启动 Arm Planner（`:7050`），再启动本控制台（`:7051`）  
2. 确认左侧 **服务地址**，点 **加载清单**  
3. （可选）**准备工作区**，或点 **跳过准备**  
4. 中间 **功能组合**（推荐 EC616 R1 / R5/R9、R8 API 冒烟 对比）逐步或一键；或切 **单接口** 排障  
5. 看可视化报告；需要时打开顶栏 **目标 API**（Swagger）  

可选：顶栏 **演示**（慢速框选说明）、**验收**、**浅色/深色**。

## 启动

```bat
start_web.bat
```

浏览器：`http://127.0.0.1:7051/`。

CLI：

```bat
call env_python.bat
set PYTHONPATH=src
python -m arm_client catalog
python -m arm_client validate
python -m arm_client validate --json --out report.json
python -m arm_client web --port 7051
```

## 能力

- **功能组合**：多步 OpenAPI 编排（R1 拉模式、R5 路径几何、R5/R9 一键对比等）
- **Per-API 单测**：每个 OpenAPI 操作一颗 **单测**；官方 summary/description
- **表单 ↔ 原始 JSON**：POST/PUT 双向同步
- **结果双视图**：可视化 + 原始 JSON；三维工作区可跟 workspace_viz
- **列表工具**：搜索 / 分组筛选 / 仅失败
- **准备工作区** / **全部单测** / OpenAPI 覆盖对照（`shutdown` 默认拦截）

## 与 Planner 联调提示

| 步骤 | OpenAPI | 说明 |
|------|---------|------|
| 加载构型 | `POST /api/runtime/load-profile` | `elite_ec616` |
| 双墙场景 | `POST /api/scene/reload-builtin?persist=true` | R5/R9 演示 |
| 路径对比 | `POST /api/plan/optimize-compare` | 与 Planner 顶栏「路径对比」同源 |
| 规划 | `POST /api/plan/run` | `extra.path_optimize` / `traj_optimize`；`store=false` 不覆盖 last |
| 关节空间 | `POST /api/model/joint_convert` | machine↔URDF（R8 sync/pull_path 公式） |
| 路径 FK | `POST /api/model/path_fk` | MoveIt 路点 → EE 折线叠画 |
| R8 清单 | `GET /api/r8/actions` · `GET /api/r8/recipes` | 枚举动作 / 命名组合 |
| R8 专用 | `POST /api/r8/sync` · `plan` · `pull-path` · `launch` · `stop` | MoveIt REST（无需 body.action） |
| R8 组合 | `POST /api/r8/recipes/{id}/run` | `smoke` / `headless_plan` / `rviz_pull` |
| R8 冒烟 | `GET /api/r8/status` · `recipes/smoke/run` | 无 ROS 也可 |
| 客户端抽象 | `arm_client.moveit.MoveItClient` | 专用 REST + combo_* 功能组合 |

客户端单测：

```bat
set PYTHONPATH=src
python -m pytest tests/moveit -q
python -m pytest tests/test_r8_api_sync.py -q
set ARM_CLIENT_LIVE=1
python -m pytest tests/moveit -q
```

案例包细节见 [`config/cases/README.md`](config/cases/README.md)。
