# Elite EC616 临时机型 — API 上传与轨迹规划复现

> 日期：2026-11-29  
> Base URL：`http://127.0.0.1:7050`  
> 本目录为客户端配置包（**非**服务端内置）。服务端仅内置 `demo_6r` / `elite_cs66`。  
> 请求实录：同目录 [`_api_repro_calls.json`](./_api_repro_calls.json)  
> 一键脚本：`arm-client/tools/_ec616_api_repro.py`

---

## 1. 原则

| 类型 | 说明 |
|------|------|
| CS66 | 服务端内置；臂/工具数模走固定 `/models/cs66/...` |
| EC616 | **临时机型**；DH、URDF、工具 STL、场景、规划参数全部由 API / 本配置包提供 |
| 服务端 | 不应出现 EC616 产品硬编码；临时资源经会话 `GET /api/runtime/assets/{root_id}/...` 提供 |

**运动学要点（machine_deg）**

- `q = deg2rad(示教机角度)`，`theta_offset` **全部为 0**
- `joint_offset` 只用于 URDF 可视化（`viz.joint_offset_rad`），**不要**写进 DH
- teach pose1 法兰期望约 `[-0.249834, -0.168208, 0.478953]` m

---

## 2. 本目录内容

```text
elite_ec616/
  robot.yaml              # DH + urdf_path + viz + tool
  scene.yaml              # 空障碍，collision_mode=mesh
  plan_defaults.yaml
  models/ec616/           # URDF + STL（可与 sensors-arm 同源）
    ec616.urdf
    meshes/AG95.STL       # 大寰 AG-95 工具包络
    meshes/Link*.STL ...
  _api_repro_calls.json   # 一次成功复现的请求体
  api_repro.md            # 本文档
```

关键路径（本机）：

- 配置包根：`c:\Users\user\Desktop\arm-client\config\cases\elite_ec616`
- `robot.yaml`：`...\elite_ec616\robot.yaml`
- AG95：`...\elite_ec616\models\ec616\meshes\AG95.STL`
- URDF：`...\elite_ec616\models\ec616\ec616.urdf`

---

## 3. 起终点（teach pose1 → pose3，rad）

示教角度（machine_deg）→ 弧度：

| | J1 | J2 | J3 | J4 | J5 | J6 |
|--|----|----|----|----|----|-----|
| start (pose1) | 178.651° | -117.16° | 118.141° | -84.375° | 89.94° | -2.698° |
| goal (pose3) | 182.086° | -124.934° | 106.123° | -86.919° | 83.258° | -11.985° |

```json
"start": [3.11804816198, -2.044827751637, 2.061949431599, -1.47262155637, 1.569749129244, -0.047088983219],
"goal":  [3.178000221786, -2.180509647687, 1.852195762094, -1.517022732541, 1.453126228625, -0.209177710852]
```

---

## 4. 推荐流程（上传构型 → 规划 → 取结果）

以下与 `_api_repro_calls.json` 一致。Content-Type：`application/json`。

### 步骤 1 — 创建并激活用户构型

`POST /api/runtime/profiles`

用 `from_path` 导入本目录 `robot.yaml`（保留 `viz` / `urdf_link_names` / `tool`），并附带 scene、plan_defaults。

```json
{
  "id": "tmp_ec616_client",
  "label": "tmp EC616 (client repro)",
  "description": "temporary — delete after repro",
  "from_path": "c:\\Users\\user\\Desktop\\arm-client\\config\\cases\\elite_ec616\\robot.yaml",
  "scene": {
    "frame": "world",
    "collision_mode": "mesh",
    "check_self_collision": false,
    "obstacles": []
  },
  "plan_defaults": {
    "space": "joint",
    "seed": 7,
    "max_iterations": 10000,
    "goal_tolerance": 0.12,
    "step_size": 0.18,
    "collision_resolution": 0.08,
    "timeout_s": 60,
    "return_tree": false,
    "tree_max_nodes": 2000,
    "strict_params": false,
    "default_algorithm": "bi_rrt",
    "extra": { "goal_bias": 0.25 }
  },
  "start_q": [3.11804816198, -2.044827751637, 2.061949431599, -1.47262155637, 1.569749129244, -0.047088983219],
  "goal_q": [3.178000221786, -2.180509647687, 1.852195762094, -1.517022732541, 1.453126228625, -0.209177710852],
  "activate": true,
  "overwrite": true
}
```

期望：`200`；构型激活；会话注册 URDF 资源根（GUI 经 `/api/runtime/assets/...` 拉网格）。

> 注意：用户构型会出现在 GUI 构型下拉框。临时试完请执行步骤 7 删除，避免与内置 CS66 混淆。

### 步骤 2 — 挂 AG-95 工具 mesh

`PUT /api/model/tool`

临时工具**必须**显式传 `mesh_paths`（不会回退到 CS66 EFG-C65）。

```json
{
  "enabled": true,
  "name": "dahuan_ag95",
  "type": "aabb",
  "use_mesh": true,
  "pose": { "xyz": [0.0, 0.0, 0.09], "rpy": [0.0, 0.0, 0.0] },
  "radius": 0.12,
  "size": [0.10, 0.10, 0.18],
  "mesh_unit": "m",
  "mesh_paths": [
    "c:\\Users\\user\\Desktop\\arm-client\\config\\cases\\elite_ec616\\models\\ec616\\meshes\\AG95.STL"
  ]
}
```

期望：`mesh_ready=true`，`files=["AG95.STL"]`，`urls` 形如 `/api/runtime/assets/<root_id>/...`。

### 步骤 3 — 场景（空障碍）

`PUT /api/scene?persist=false`

```json
{
  "frame": "world",
  "collision_mode": "mesh",
  "check_self_collision": false,
  "obstacles": []
}
```

### 步骤 4 —（可选）FK 核对

`POST /api/model/fk`

```json
{
  "q": [3.11804816198, -2.044827751637, 2.061949431599, -1.47262155637, 1.569749129244, -0.047088983219]
}
```

期望末端约 `[-0.249833, -0.168209, 0.478956]`（相对 teach 误差 ≪ 1 mm）。

### 步骤 5 — 路径规划

`POST /api/plan/run`

```json
{
  "start": [3.11804816198, -2.044827751637, 2.061949431599, -1.47262155637, 1.569749129244, -0.047088983219],
  "goal": [3.178000221786, -2.180509647687, 1.852195762094, -1.517022732541, 1.453126228625, -0.209177710852],
  "params": {
    "algorithm": "bi_rrt",
    "seed": 7,
    "timeout_s": 60,
    "max_iterations": 10000,
    "goal_tolerance": 0.12,
    "step_size": 0.18,
    "collision_resolution": 0.08
  }
}
```

**本次实测**

| 字段 | 值 |
|------|-----|
| success | `true` |
| algorithm | `bi_rrt` |
| job_id | `d994d0ce-276c-41aa-b103-51746a2297a3` |
| 路点数 | 2 |
| metrics.message | 直连可行（跳过随机树） |

成功时服务端会自动生成时间轨迹。

### 步骤 6 — 取规划结果与时间轨迹

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/plan/last` | 最近一次路径规划 |
| GET | `/api/plan/last/trajectory?include_samples=false` | 时间轨迹摘要 |
| GET | `/api/plan/last/workspace_viz` | 画布：路径 + URDF 元数据（可选） |

**本次轨迹实测**

| 字段 | 值 |
|------|-----|
| duration | ≈ 0.745 s |
| n_samples | 39 |
| collision_verify.ok | `true` |

需要全量采样时改用 `include_samples=true`。

### 步骤 6c — 多机位录像并下载 MP4

`POST /api/plan/last/video`（响应体为 `video/mp4` 附件，不是 JSON）

录像优先用 **PyQt WebEngine 打开 `/render/video.html`**，抓取与 GUI 相同的 Three.js 画布（URDF/工具 STL、障碍物、路径/轨迹）；失败时才回退 pyvista 离屏。

```json
{
  "source": "trajectory",
  "speed": 1.0,
  "fps": 24,
  "width": 1280,
  "height": 720,
  "cameras": ["iso", "front", "side", "top"],
  "layout": "grid",
  "show_path": true,
  "show_traj": true,
  "max_duration_s": 60
}
```

保存到本目录 `ec616_playback.mp4`（脚本默认路径）。仅元数据可用 `POST /api/plan/last/video/meta`。

```bash
curl -X POST http://127.0.0.1:7050/api/plan/last/video \
  -H "Content-Type: application/json" \
  -d @- -o ec616_playback.mp4 <<'EOF'
{"source":"trajectory","speed":1,"fps":24,"cameras":["iso","front","side","top"],"layout":"grid"}
EOF
```

### 步骤 7 — 清理临时构型

`DELETE /api/runtime/profiles/tmp_ec616_client`

期望：`{"ok": true, "id": "tmp_ec616_client", ...}`，GUI 构型列表只剩内置项。

---

## 5. 更短替代：load-case（不落用户构型）

若不想写入 `%APPDATA%/arm-planner/.../user_profiles/`：

`POST /api/runtime/load-case`

```json
{
  "path": "c:\\Users\\user\\Desktop\\arm-client\\config\\cases\\elite_ec616"
}
```

目录内自动加载 `robot.yaml` / `scene.yaml` / `plan_defaults.yaml`，然后从上面的**步骤 2 → 6** 继续即可（可跳过步骤 1、7）。

---

## 6. 调用顺序一览

| # | Method | Path | 作用 |
|---|--------|------|------|
| 1 | POST | `/api/runtime/profiles` | 上传 robot（from_path）+ scene + plan_defaults 并激活 |
| 2 | PUT | `/api/model/tool` | 显式挂 AG95 STL |
| 3 | PUT | `/api/scene?persist=false` | 空场景 + mesh 碰撞 |
| 4 | POST | `/api/model/fk` | （可选）FK 校验 |
| 5 | POST | `/api/plan/run` | 规划（自动生成轨迹） |
| 6a | GET | `/api/plan/last` | 路径结果 |
| 6b | GET | `/api/plan/last/trajectory?include_samples=false` | 时间轨迹 |
| 6c | POST | `/api/plan/last/video` | 多机位 MP4 下载 → `ec616_playback.mp4` |
| 7 | DELETE | `/api/runtime/profiles/tmp_ec616_client` | 删除临时构型 |

---

## 7. 常见失败原因

| 现象 | 原因 | 处理 |
|------|------|------|
| 起/终点与障碍碰撞，FK 偏约 0.8 m | DH 把 `joint_offset` 写进了 `theta_offset` | 保持 `theta_offset: 0`，用 machine_deg |
| `dahuan_ag95` 却加载了 EFG-C65 | 未传 `mesh_paths` | 必须显式传 AG95 绝对路径 |
| GUI 只有胶囊杆、无数模 | 未加载带 `urdf_path` 的配置 / 资产未注册 | 用本包 `load-case` 或 `from_path`；看 `preview_fk` 的 `urdf` 是否为 `/api/runtime/assets/...` |
| 构型下拉出现 EC616 | 用户构型未删 | `DELETE /api/runtime/profiles/{id}` |

---

## 8. 相关脚本

```bash
# 完整复现并写回 _api_repro_calls.json
python arm-client/tools/_ec616_api_repro.py
```
