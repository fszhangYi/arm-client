# API 结果字段说明

| 项 | 内容 |
|----|------|
| 目的 | 说明 Arm Client **单测**与**功能组合**返回结果中常见字段的含义，配合界面「结果说明」页签阅读 |
| 范围 | Planner（默认 `:7050`）OpenAPI 响应 + Client 本地封装（`/api/cases/run`、`/api/ec616/*`、历史等） |
| 日期 | 2026-12-03 |
| 界面 | 右侧栏「结果说明」= 中文结论 + 字段卡；「原始 JSON」= 完整响应 |

> 约定：字段名以 JSON 键为准；类型为常见取值。未列出的键以 OpenAPI `/docs` 与原始 JSON 为准。

---

## 1. 怎么读一次结果

1. 先看 **通过 / 未通过** 徽章与一句话说明。  
2. 再看 **关键字段解读** 卡片：中文名、当前值、含义。  
3. 需要图表/表格时看下方 **可视化细节**。  
4. 排障或对接时再打开 **原始 JSON**。

功能组合多步时，点左侧步骤或上方胶囊切换；每步独立解释。

---

## 2. Client 封装层（单测 / 组合公共外壳）

### 2.1 `POST /api/cases/run` 响应

| 字段 | 类型 | 说明 |
|------|------|------|
| `ok` | bool | 本步业务是否通过（含 Client 断言）。 |
| `result` | object | 见 §2.2 `StepResult`。 |
| `prereq_results` | array | 自动补跑的前置接口结果列表（元素同 `StepResult`）。 |
| `error` | string? | 顶层错误摘要（异常或无法构造 result 时）。 |
| `history_run_id` | string? | 写入本地历史库的 run id（开启 `history_kind` 时）。 |
| `context` | object? | 工作区上下文摘要（profile、已通过 op 等，视实现而定）。 |

### 2.2 `StepResult`（`result` / 列表元素）

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | string | 步骤 id。 |
| `title` | string | 步骤标题。 |
| `group` | string | 分组（catalog 分组名）。 |
| `openapi_op` | string | 如 `POST /api/plan/run`。 |
| `status` | string | `passed` \| `failed` \| `skipped` \| `running`。 |
| `optional` | bool | 是否可选步。 |
| `skip_reason` | string? | 跳过原因。 |
| `check_error` | string? | HTTP 可能成功但业务断言失败时的原因。 |
| `call` | object? | 见 §2.3。 |

### 2.3 `call`（HTTP 调用记录）

| 字段 | 类型 | 说明 |
|------|------|------|
| `method` | string | GET/POST/…；本地路由可能为 `LOCAL`。 |
| `path` | string | 实际请求路径。 |
| `status` | int | HTTP 状态码。 |
| `ok` | bool | 传输层是否成功（通常 2xx）。 |
| `elapsed_ms` | number | 往返耗时（毫秒）。 |
| `request_json` | any | 请求体（可能被历史库截断）。 |
| `response_json` | any | **业务正文**；「结果说明」主要解读此对象。 |
| `response_text` | string | 非 JSON 时的原文。 |
| `content_type` | string | 响应 Content-Type。 |
| `error` | string? | 网络/解析错误。 |
| `openapi_op` | string | 对应 OpenAPI 操作键。 |

### 2.4 全量验收 `POST /api/validate`

| 字段 | 类型 | 说明 |
|------|------|------|
| `ok` | bool | 全部必选步通过且未取消。 |
| `cancelled` | bool | 是否中途取消。 |
| `report` | object | 含 `steps[]`、`summary`、`by_op`、`coverage` 等。 |
| `history_run_id` | string | 整次验收写入历史的 run id。 |

`report.summary`：`passed` / `failed` / `skipped` / `total_steps`。

---

## 3. 通用业务字段（多接口复用）

| 字段 | 类型 | 说明 |
|------|------|------|
| `ok` | bool | 模块/接口总体成功。 |
| `success` | bool | 规划类接口：是否找到无碰路径。 |
| `error` / `message` | string | 错误或提示文案。 |
| `detail` | any | FastAPI 校验/异常详情。 |
| `dof` | int | 关节自由度。 |
| `profile_id` | string | 当前构型 id（如 `elite_ec616`）。 |
| `algorithm` | string | 规划算法 id。 |
| `job_id` | string | 规划任务 id，关联 `GET /api/plan/last*`。 |
| `path` | number[][] | 几何路径：每行一个关节向量（**rad**）。 |
| `n_waypoints` | int | 路点数。 |
| `planning_time_ms` / `_s` | number | 规划耗时。 |
| `seed` / `seed_used` | int | 请求种子 / 实际使用种子。 |
| `trajectory` | object | 赋时轨迹摘要，常见子字段见下表。 |
| `commands` | array | 执行方言指令列表。 |
| `n_commands` | int | 指令条数。 |
| `adapter_id` | string | 执行适配器（如 `ec616_tt`）。 |
| `session_id` | string | 推模式会话 id。 |
| `obstacles` | array | 场景障碍。 |
| `persisted_to` | string | 落盘路径。 |
| `dry_run` | bool | 是否空跑（不连真机）。 |
| `source` | string | 数据来源（`dry_run` / `client_submitted` 等）。 |
| `mode` | string | 工作模式或 G+ 模式标签。 |
| `module_id` | string | G+ 模块号 `G1`…`G12`。 |
| `gate` | string | 门禁结论：`PASS` / `REJECT` / `WARN` / `FAIL` / `DIAGNOSED` 等。 |
| `ui_blurb` | string | 给人看的一句话结论。 |
| `report` | object | G+/分析结构化报告（内部再含 gate、指标等）。 |
| `missing` | string[] | 诚实声明的能力缺口。 |

### 3.1 `trajectory` 常见子字段

| 字段 | 说明 |
|------|------|
| `samples` | `{t,q,qd?,qdd?}` 时间序列。 |
| `duration_s` | 总时长（秒）。 |
| `dt` | 采样周期（秒）。 |
| `method` | 赋时方法（梯形、S 曲线、topp_lite 等）。 |
| `n_samples` | 采样点数。 |

---

## 4. Planner：规划与模型

### 4.1 `POST /api/plan/run`

| 字段 | 说明 |
|------|------|
| `success` | 是否找到路径。 |
| `algorithm` | 使用的算法。 |
| `job_id` | 结果 id。 |
| `path` | 关节路点（rad）。 |
| `planning_time_ms` | 耗时。 |
| `trajectory` | 若已赋时则附带。 |
| `message` / `error` | 失败原因。 |

**读法**：`success=true` 且 `path.length≥2` 才有可回放几何；时长看 `trajectory.duration_s`。

### 4.2 `GET /api/plan/last` 及 `.../trajectory` / `.../workspace_viz`

| 字段 | 说明 |
|------|------|
| 同规划摘要 | 缓存的上一次 run。 |
| `path_frames` / `traj_frames` | FK 位姿帧，供三维。 |
| `frames` | 兼容字段：优先 timed 否则 path。 |

### 4.3 `POST /api/runtime/load-profile`

| 字段 | 说明 |
|------|------|
| `ok` | 是否加载成功。 |
| `profile` / `profile_id` | 构型元数据。 |
| `loaded` | dof、限位等摘要。 |

### 4.4 `GET /api/model`、`POST /api/model/fk|ik`

| 字段 | 说明 |
|------|------|
| `dof` / 关节名 | 模型只读信息。 |
| FK/IK 位姿或关节解 | 见具体响应；失败时看 `ok`/`error`。 |

### 4.5 `POST /api/plan/optimize-compare`（R5/R9）

| 字段 | 说明 |
|------|------|
| `runs` / `results` | 各分支（基线/R5/R5+R9）指标与路径摘要。 |
| `ok` | 对比流程是否完成。 |

路点数、折角、长度等以各 run 对象内字段为准。

### 4.6 `POST /api/plan/topp-retime` / G9

| 字段 | 说明 |
|------|------|
| `plugin` / `plugin_kind` | 实现标识（如 `g9.topp_lite.v1` / `topp_retime`）。 |
| `geometry_fixed` | true=只改时间律。 |
| `duration_before_s` / `duration_after_s` | 重赋时前后时长。 |
| `duration_ratio` | after/before。 |
| `compare_only` | true=不覆盖 `last_trajectory`。 |
| `baseline_snapshotted` | 是否可 restore。 |
| `gate` | PASS/WARN/FAIL/RESTORED 等。 |

---

## 5. Planner：执行导出

### 5.1 `POST /api/execution/export` / `preview`

| 字段 | 说明 |
|------|------|
| `adapter_id` | 方言。 |
| `commands` | 指令数组（含 op/参数，视适配器而定）。 |
| `n_commands` | 条数。 |
| `ok` | 导出是否成功。 |
| `require_executable`（请求侧） | 为 true 时需先过可执行检查。 |

### 5.2 会话 `POST /api/execution/sessions*`

| 字段 | 说明 |
|------|------|
| `session_id` | 后续 telemetry/complete 使用。 |
| 遥测/完成体 | 含 measured 或统计；以 OpenAPI 为准。 |

---

## 6. G+ 模块（`/api/gplus/modules/{id}/run|analyze`）

公共：`ok`、`module_id`、`gate`、`report`、`ui_blurb`、`error`、`missing`。

### 6.1 G3 可执行门禁（run）

| 字段 | 说明 |
|------|------|
| `report.gate` | `PASS` 放行 / `REJECT` 拒绝。 |
| `report.require_executable` | 是否按可执行要求检查。 |
| `report.fault_taxonomy` | 故障分类。 |

### 6.2 G4 Catalog 跑分（run）

| 字段 | 说明 |
|------|------|
| `report.summary.success_rate` | 成功率 0–1。 |
| `report.summary.p95_plan_time_s` | 规划耗时 P95。 |
| `report.summary.n_ok` / `n_trials` | 成功数 / 总试次。 |
| `report.thresholds` | 门槛（如 `success_rate_min`）。 |
| `report.trials[]` | 单次：`scene_id`、`ok`、`plan_time_s`、`n_waypoints`、`fail_class` 等。 |
| `report.fail_counts` | 按类计数。 |

### 6.3 G6 诊断（run）

| 字段 | 说明 |
|------|------|
| `report.reason_codes` | 如 `OK`、`TIMEOUT`、`NO_LAST_PLAN`。 |
| `report.plan_params` | 冻结的算法/种子/超时/R5·R9。 |
| `report.result_summary` | 最近规划压缩摘要。 |
| `report.retry_chain` | 换种重试记录（`from_seed`→`to_seed`）。 |

### 6.4 G7 段模板（run）

| 字段 | 说明 |
|------|------|
| `report.segments` / 段路点 | 接近/过程/撤离。 |
| `report.apply_to_form` | 建议写回的 `start_q`/`goal_q`。 |
| `report.contract_version` | 契约版本。 |

### 6.5 G1 / G2 / G5 / G11（analyze）

| 字段 | 说明 |
|------|------|
| `materials` | Client 交卷材料（measured、scenario、示教点等）。 |
| G1 | 跟踪误差、`measured_source` 等在 `report`。 |
| G2 | 剧本 id、期望停因 vs 观测。 |
| G5 | FK/TCP 残差；无 measured 时可能 `incomplete`。 |
| G11 | `identification.params`、`residual_rms`、`n_samples`、`persisted_to`。 |

**重要**：G1/G2/G5/G11 的 `/run` 不伪造真机数据；真材料由 Client 配方准备后 `analyze`。

### 6.6 G8 / G10 / G12

| 模块 | 说明 |
|------|------|
| G8 | 离线骨架：`assumed_apis`、`blocked_reason`；真 MoveIt 需 Linux ROS。 |
| G10/G12 | `mode=deferred` 占位，看 `missing`。 |

---

## 7. Client 本地 EC616

### 7.1 `POST /api/ec616/pull-run`

| 字段 | 说明 |
|------|------|
| `ok` | 执行/模拟是否按门控通过。 |
| `dry_run` | true=未连真机。 |
| `execution.measured` | 实测序列（`t`、`q`/`q_rad` 等）。 |
| `execution.faults` | 故障列表。 |
| `execution.n_commands` | 下发指令数。 |
| `analyze` / `tracking` | 峰值误差、滞后、超差占比等。 |
| `safety.phase` | R2 相位。 |
| `stop_reason` | 结束原因。 |

### 7.2 G2/G5/HIL/动力学录制等

路径形如 `/api/ec616/g2/*`、`/api/ec616/g5/*`、`/api/model/dynamics/record*`（经 Client 转发或本地）。  
字段随剧本/材料变化；优先读 `ok`、`materials`、`error`，细节对照配方 hint 与原始 JSON。

---

## 8. R8 MoveIt 旁路

| 接口 | 关键字段 |
|------|----------|
| `GET /api/r8/status` | 是否可用、workspace、ROS、受阻原因。 |
| `POST /api/r8/sync\|plan\|pull-path` | 成功时 path/耗时；失败时 `error`/`message`（无 ROS 时多为指引）。 |
| `GET /api/r8/recipes` | 配方列表（含 smoke）。 |

---

## 9. 操作历史（结果栏旁路）

历史模态数据来自 SQLite，不是 Planner 业务字段，但重现后仍走上述 API：

| 字段 | 说明 |
|------|------|
| `run_id` / `kind` | recipe / unit / replay。 |
| `steps[].op/method/path` | 当时调用。 |
| `steps[].request_json` | 重放用；`truncated=true` 时无法重放。 |
| `steps[].response_ok` / `elapsed_ms` / `error` | 当时结果摘要。 |

详见 [`操作历史库设计.md`](./操作历史库设计.md)。

---

## 10. 维护说明

- 界面字段卡词典：`src/arm_client/web/static/js/result_explain.js`（`FIELD_META` / `OP_PROFILES`）。  
- 新增高频 API 时：补 `OP_PROFILES` 一条，并在本文对应章节加表。  
- 权威 schema 仍以 Planner `http://127.0.0.1:7050/docs` 为准；本文侧重**验收时怎么读**。
