# Arm Client

同级于 [`arm`](../arm) 的 **目标 API 验证控制台**：用与 Arm Planner 相同的 FastAPI + 静态 UI 架构，对 `http://127.0.0.1:7050` 上全部 HTTP API 做有序冒烟与 OpenAPI 覆盖对照。

产品化 / 易用性计划见：[`产品化计划.md`](产品化计划.md)、[`易用性改善计划.md`](易用性改善计划.md)。

## 5 步上手（GUI）

1. 先启动 Arm Planner（`:7050`），再启动本控制台（`:7051`）  
2. 确认左侧 **服务地址**，点 **加载清单**  
3. （可选）**准备工作区**，或点 **跳过准备**  
4. 点选接口 → **单测**；或 **全部单测**  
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

- **Per-API 单测**：每个 OpenAPI 操作一颗 **单测**；官方 summary/description/字段说明（简要 + 可展开详细）
- **表单 ↔ 原始 JSON**：POST/PUT 双向同步；布尔 query、关节向量、场景障碍物、工具 pose 等友好输入
- **Live 选项 / 预填**：算法、适配器、构型、job_id、写回类 GET 预填
- **结果双视图**：可视化 + 原始 JSON
- **列表工具**：搜索 / 分组筛选 / 仅失败
- **准备工作区** / **全部单测** / OpenAPI 覆盖对照（`shutdown` 默认拦截）

## 与「创建机械臂 → 场景/夹爪 → 规划」相关的用例

| 步骤 | OpenAPI | 说明 |
|------|---------|------|
| 创建构型 | `POST /api/runtime/profiles` | DH/MDH 或 `from_path`；草稿带示例 6R |
| 列出/加载 | `GET /api/runtime/profiles`、`POST /api/runtime/load-profile` | 目标区 Profile 下拉跟 live 同步 |
| 删除用户构型 | `DELETE /api/runtime/profiles/{profile_id}` | 不可删内置 |
| 夹爪 | `PUT /api/model/tool` | 预填当前工具 |
| 场景 | `PUT /api/scene` | 预填当前场景整表 |
| 路径/轨迹 | `POST /api/plan/run`、`POST /api/plan/trajectory` | 关节 start/goal 按 DOF 编辑 |

客户端案例包（自带 mesh）：[`config/cases/README.md`](config/cases/README.md)（`elite_ec616` / `cs66_client`）。

配置见 `config/client.yaml`。
