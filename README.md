# arm-client

同级于 `arm` 的 API 验证控制台：用与 arm-planner 相同的 FastAPI + 深色静态 UI 架构，对 `http://127.0.0.1:7050` 上全部 HTTP API 做有序冒烟与 OpenAPI 覆盖对照。

## 启动

先启动 arm（`:7050`），再：

```bat
start_web.bat
```

浏览器打开 `http://127.0.0.1:7051/`。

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

- **Per-API 单测**：每个 OpenAPI 操作一颗 **Test**；带官方 summary/description/字段说明（简要 + 可展开详细）
- **表单 ↔ Raw**：POST/PUT 结构化表单与 JSON 双向同步；布尔 query、关节向量、场景障碍物、工具 pose 等友好输入
- **Live 选项 / 预填**：算法、适配器、构型、job_id、写回类 GET 预填（scene / tool / plan defaults / 创建构型示例等）
- **结果双视图**：可视化（摘要芯片 / 表格 / 结构树）+ Raw JSON
- **准备工作区** / **全部单测** / OpenAPI 覆盖对照（`shutdown` 默认拦截）

## 与「创建机械臂 → 场景/夹爪 → 规划」相关的用例

| 步骤 | OpenAPI | 说明 |
|------|---------|------|
| 创建构型 | `POST /api/runtime/profiles` | DH/MDH 或 `from_path`；草稿带示例 6R；`overwrite` 可覆盖用户构型 |
| 列出/加载 | `GET /api/runtime/profiles`、`POST /api/runtime/load-profile` | Target 区 Profile 下拉会跟 live 列表同步 |
| 删除用户构型 | `DELETE /api/runtime/profiles/{profile_id}` | 单测会先 create 再 delete；不可删内置 |
| 夹爪 | `PUT /api/model/tool` | 预填当前工具 |
| 场景 | `PUT /api/scene` | 预填当前场景整表 |
| 路径/轨迹 | `POST /api/plan/run`、`POST /api/plan/trajectory` | 关节 start/goal 按 DOF 向量编辑 |

配置见 `config/client.yaml`。
