/**
 * Friendly result explanations for unit tests and recipe steps.
 * Renders narrative + labeled field cards; raw JSON stays on the Raw tab.
 */
(function (global) {
  "use strict";

  /** @type {Record<string, {label:string, meaning:string, format?:string}>} */
  var FIELD_META = {
    ok: {
      label: "总体成功",
      meaning: "本步/本模块是否按约定通过。true=通过；false=失败或被门禁拒绝（部分演示步「失败即通过」除外）。",
    },
    success: {
      label: "规划成功",
      meaning: "采样规划是否找到无碰几何路径。true 时通常伴随 path；false 时看 message / reason。",
    },
    error: {
      label: "错误信息",
      meaning: "人类可读失败原因；优先据此排查，再看 HTTP 状态与完整 JSON。",
    },
    message: {
      label: "说明消息",
      meaning: "服务端附带的短说明（成功提示或失败摘要）。",
    },
    detail: {
      label: "详情/校验错误",
      meaning: "FastAPI 校验失败或异常详情；可能是字符串或对象。",
    },
    status: {
      label: "步骤状态",
      meaning: "Client 单测步骤状态：passed / failed / skipped / running。",
    },
    check_error: {
      label: "断言失败",
      meaning: "Client 对响应做业务检查未通过时的原因（与 HTTP 200 可并存）。",
    },
    skip_reason: {
      label: "跳过原因",
      meaning: "本步未实际调用（缺前置、可选跳过、破坏性未授权等）。",
    },
    algorithm: {
      label: "规划算法",
      meaning: "本次使用的采样/搜索算法 id，如 bi_rrt、rrt_connect。",
    },
    job_id: {
      label: "规划任务 ID",
      meaning: "本次规划结果的标识，可用于 GET /api/plan/last* 关联。",
    },
    path: {
      label: "几何路径",
      meaning: "关节空间路点序列（rad）。只描述形状，不含时间律；路点数越多通常折线越密。",
      format: "path",
    },
    waypoints: {
      label: "路点",
      meaning: "与 path 类似的路点列表，视接口而定。",
      format: "path",
    },
    n_waypoints: {
      label: "路点数",
      meaning: "几何路径中的配置点数（含起终点）。",
    },
    planning_time_ms: {
      label: "规划耗时",
      meaning: "服务端规划用时（毫秒）。过大可能超时或场景过难。",
      format: "ms",
    },
    planning_time_s: {
      label: "规划耗时",
      meaning: "规划用时（秒）。",
      format: "s",
    },
    seed: {
      label: "随机种子",
      meaning: "采样规划随机种子；相同种子有利于复现。",
    },
    seed_used: {
      label: "实际种子",
      meaning: "本次真正使用的种子（可能因重试而与请求 seed 不同）。",
    },
    dof: {
      label: "自由度",
      meaning: "当前构型关节数（EC616 一般为 6）。",
    },
    profile_id: {
      label: "构型 ID",
      meaning: "已加载的机器人构型，如 elite_ec616。",
    },
    profile: {
      label: "构型信息",
      meaning: "构型元数据对象（id、名称、来源路径等）。",
    },
    loaded: {
      label: "已加载摘要",
      meaning: "load-profile 后的模型摘要（dof、限位、工具等）。",
    },
    trajectory: {
      label: "时间轨迹",
      meaning: "对 path 赋时后的轨迹：samples / duration_s / dt / method。用于回放与导出。",
      format: "trajectory",
    },
    duration_s: {
      label: "轨迹时长",
      meaning: "整段时间轨迹总时长（秒）。",
      format: "s",
    },
    duration_before_s: {
      label: "重赋时前时长",
      meaning: "G9 TOPP 前基线轨迹时长（秒）。",
      format: "s",
    },
    duration_after_s: {
      label: "重赋时后时长",
      meaning: "G9 TOPP 后时长（秒）；几何路径不变。",
      format: "s",
    },
    duration_ratio: {
      label: "时长比",
      meaning: "after/before；小于 1 表示加速，大于 1 表示放慢（如力矩约束缩放）。",
    },
    samples: {
      label: "采样点",
      meaning: "轨迹或辨识/分析用的时间采样序列（常含 t,q,qd,qdd 或误差字段）。",
      format: "array",
    },
    commands: {
      label: "执行指令",
      meaning: "导出给控制器的指令序列（方言相关，如 movej/servoj）。",
      format: "array",
    },
    n_commands: {
      label: "指令条数",
      meaning: "导出或会话中的指令数量。",
    },
    adapter_id: {
      label: "执行适配器",
      meaning: "执行契约方言，如 ec616_tt。",
    },
    session_id: {
      label: "执行会话",
      meaning: "推模式会话 id；遥测与 complete 依赖它。",
    },
    mode: {
      label: "模式",
      meaning: "接口工作模式（如 G+ deferred / server_service，或执行 dry_run）。",
    },
    module_id: {
      label: "G+ 模块",
      meaning: "G1–G12 模块编号。",
    },
    gate: {
      label: "门禁结论",
      meaning: "PASS/REJECT/WARN/FAIL/DIAGNOSED 等；决定是否放行或演示是否达标。",
    },
    report: {
      label: "模块报告",
      meaning: "G+ 或分析接口的结构化报告（含 ui_blurb、指标、冻结参数等）。",
      format: "object",
    },
    ui_blurb: {
      label: "界面摘要",
      meaning: "面向操作者的一句话结论，优先阅读。",
    },
    require_executable: {
      label: "要求可执行",
      meaning: "为 true 时轨迹须通过 R3/G3 限幅检查才算放行。",
    },
    fault_taxonomy: {
      label: "故障分类",
      meaning: "可执行性/安全相关的故障类别列表或统计。",
    },
    reason_codes: {
      label: "原因码",
      meaning: "G6 等诊断给出的符号化原因（如 OK、TIMEOUT、NO_LAST_PLAN）。",
    },
    plan_params: {
      label: "规划参数快照",
      meaning: "诊断冻结的算法、种子、超时、R5/R9 开关等，便于复现。",
      format: "object",
    },
    result_summary: {
      label: "结果摘要",
      meaning: "最近一次规划的压缩摘要（ok、路点数、耗时、消息）。",
      format: "object",
    },
    retry_chain: {
      label: "换种重试链",
      meaning: "G6 reseed 时从旧种子到新种子的尝试记录。",
      format: "array",
    },
    trials: {
      label: "跑分试次",
      meaning: "G4 catalog 每条场景/位姿对的单次结果。",
      format: "array",
    },
    summary: {
      label: "汇总",
      meaning: "成功率、p95 耗时、试次计数等聚合指标。",
      format: "object",
    },
    thresholds: {
      label: "门槛",
      meaning: "判定 PASS/FAIL 的阈值（如 success_rate_min、p95 上限）。",
      format: "object",
    },
    fail_counts: {
      label: "失败计数",
      meaning: "按 fail_class 汇总的失败次数。",
      format: "object",
    },
    success_rate: {
      label: "成功率",
      meaning: "批跑中成功试次占比（0–1）。",
    },
    p95_plan_time_s: {
      label: "规划耗时 P95",
      meaning: "95 分位规划时间（秒），衡量尾部耗时。",
      format: "s",
    },
    segments: {
      label: "轨迹段",
      meaning: "G7 接近/过程/撤离等分段关节路点。",
      format: "array",
    },
    apply_to_form: {
      label: "写回表单",
      meaning: "建议写入 Planner 中栏的 start_q / goal_q。",
      format: "object",
    },
    contract_version: {
      label: "契约版本",
      meaning: "段模板/导出契约版本号，下游 Client 应对齐识别。",
    },
    plugin: {
      label: "插件标识",
      meaning: "如 g9.topp_lite.v1，标明实现版本。",
    },
    plugin_kind: {
      label: "插件类型",
      meaning: "能力类别，如 topp_retime（只改时间律不改几何）。",
    },
    geometry_fixed: {
      label: "几何固定",
      meaning: "true 表示路径形状未改，仅重算时间。",
    },
    compare_only: {
      label: "仅对比",
      meaning: "true 时计算 TOPP 指标但不覆盖 last_trajectory。",
    },
    baseline_snapshotted: {
      label: "已快照基线",
      meaning: "重赋时前是否保存了可 restore 的基线轨迹。",
    },
    measured: {
      label: "实测序列",
      meaning: "执行侧回传的关节实测（常含 t 与 q/q_rad，单位见字段）。",
      format: "array",
    },
    nominal: {
      label: "名义轨迹",
      meaning: "规划/导出期望轨迹，用于与 measured 对比跟踪误差。",
      format: "array",
    },
    dry_run: {
      label: "空跑",
      meaning: "true=不连真机，用模拟/合成数据验收链路。",
    },
    stop_reason: {
      label: "停因",
      meaning: "执行结束原因（正常完成、超差、急停、剧本注入等）。",
    },
    peak_tracking_error_deg: {
      label: "峰值跟踪误差",
      meaning: "实测相对名义的最大关节误差（度）。",
      format: "deg",
    },
    max_lag_s: {
      label: "最大滞后",
      meaning: "实测相对指令的最大时间滞后（秒）。",
      format: "s",
    },
    materials: {
      label: "交卷材料",
      meaning: "G1/G2/G5 等分析所需的 Client 备料（measured、scenario、示教点等）。",
      format: "object",
    },
    scenario_id: {
      label: "剧本 ID",
      meaning: "G2 安全注入场景标识。",
    },
    residual_rms: {
      label: "残差 RMS",
      meaning: "动力学辨识或标定残差均方根；越小拟合越好。",
      format: "object",
    },
    params: {
      label: "辨识参数",
      meaning: "动力学关节参数（I/b/f/g 等）或其它参数包。",
      format: "object",
    },
    persisted_to: {
      label: "落盘路径",
      meaning: "结果写入的文件路径（如 dynamics.yaml、用户场景覆盖）。",
    },
    obstacles: {
      label: "障碍物",
      meaning: "当前场景中的球/盒等碰撞体列表。",
      format: "array",
    },
    adapters: {
      label: "适配器列表",
      meaning: "可用执行适配器清单。",
      format: "array",
    },
    algorithms: {
      label: "算法列表",
      meaning: "可用规划算法清单。",
      format: "array",
    },
    profiles: {
      label: "构型列表",
      meaning: "可加载的机器人构型。",
      format: "array",
    },
    frames: {
      label: "FK 帧",
      meaning: "路点/轨迹的正向运动学位姿帧，供三维显示。",
      format: "array",
    },
    path_frames: {
      label: "路径 FK 帧",
      meaning: "几何路径各路点的连杆位姿。",
      format: "array",
    },
    traj_frames: {
      label: "轨迹 FK 帧",
      meaning: "时间轨迹采样的连杆位姿，用于动画回放。",
      format: "array",
    },
    missing: {
      label: "缺口说明",
      meaning: "模块诚实声明的未完成项（占位能力时常见）。",
      format: "array",
    },
    source: {
      label: "数据来源",
      meaning: "如 dry_run、client_submitted、monitor，标明 measured/samples 从哪来。",
    },
    method: {
      label: "方法",
      meaning: "算法/赋时/辨识方法名（trapezoid、topp_lite、ols 等）。",
    },
    elapsed_ms: {
      label: "HTTP 耗时",
      meaning: "Client 测得的本请求往返时间（毫秒）。",
      format: "ms",
    },
    response_status: {
      label: "HTTP 状态码",
      meaning: "底层 HTTP 状态；业务 ok 仍可能与 4xx/5xx 同时出现在错误页。",
    },
    history_run_id: {
      label: "历史 run",
      meaning: "写入本地 SQLite 操作历史的 run_id，可在「历史」模态查看/重现。",
    },
    prereq_results: {
      label: "前置步骤结果",
      meaning: "单测自动补跑的依赖接口结果列表。",
      format: "array",
    },
    result: {
      label: "步骤结果",
      meaning: "Client 封装的 StepResult（status、call、check_error）。",
      format: "object",
    },
    export: {
      label: "导出对象",
      meaning: "执行导出的契约内容（commands、adapter、元数据）。",
      format: "object",
    },
    execution: {
      label: "执行结果",
      meaning: "EC616 pull-run 等执行包（measured、faults、config）。",
      format: "object",
    },
    safety: {
      label: "安全门状态",
      meaning: "R2 软件安全门相位、故障锁存等。",
      format: "object",
    },
    analyze: {
      label: "分析块",
      meaning: "跟踪误差/标定/交卷分析的结构化结果。",
      format: "object",
    },
    tracking: {
      label: "跟踪指标",
      meaning: "峰值误差、滞后、超差占比等。",
      format: "object",
    },
    identification: {
      label: "辨识结果",
      meaning: "G11 OLS/RLS 输出（params、residual、n_samples）。",
      format: "object",
    },
    n_samples: {
      label: "样本数",
      meaning: "参与辨识或分析的采样条数。",
    },
    tau_unit: {
      label: "力矩单位",
      meaning: "动力学样本力矩单位（如 Nm）；与监控换算有关。",
    },
    assumed_apis: {
      label: "假定 API",
      meaning: "G8 等离线骨架声明的目标接口列表（无 ROS 时仍可读）。",
      format: "array",
    },
    blocked_reason: {
      label: "受阻原因",
      meaning: "旁路未真正执行时的原因（如缺少 ROS）。",
    },
  };

  var OP_PROFILES = {
    "POST /api/plan/run": {
      title: "路径规划",
      blurb:
        "在当前构型与场景下，从起点关节到终点搜索无碰几何路径，并可附带赋时轨迹。",
      keys: [
        "success",
        "ok",
        "algorithm",
        "job_id",
        "path",
        "n_waypoints",
        "planning_time_ms",
        "trajectory",
        "message",
        "error",
      ],
    },
    "GET /api/plan/last": {
      title: "最近规划",
      blurb: "读取服务端缓存的上一次规划结果摘要。",
      keys: ["success", "algorithm", "job_id", "path", "trajectory"],
    },
    "POST /api/runtime/load-profile": {
      title: "加载构型",
      blurb: "装入机器人模型与限位，后续规划/FK/导出都依赖它。",
      keys: ["ok", "profile_id", "profile", "loaded", "dof"],
    },
    "GET /api/model": {
      title: "模型摘要",
      blurb: "当前已加载机器人的自由度、关节名、工具等只读摘要。",
      keys: ["dof", "profile_id", "joints", "tool"],
    },
    "POST /api/execution/export": {
      title: "执行导出",
      blurb: "把最近轨迹打成指定适配器方言的 commands，供 Client/真机拉取。",
      keys: ["ok", "adapter_id", "commands", "n_commands", "trajectory"],
    },
    "POST /api/execution/preview": {
      title: "执行预览",
      blurb: "不落盘地预览导出契约与指令形态。",
      keys: ["ok", "adapter_id", "commands", "n_commands"],
    },
    "POST /api/plan/optimize-compare": {
      title: "R5/R9 路径对比",
      blurb: "同一题下对比基线 / R5 / R5+R9 的路点数与几何指标，并可叠画。",
      keys: ["ok", "runs", "results", "job_id"],
    },
    "POST /api/plan/topp-retime": {
      title: "白盒 TOPP 重赋时",
      blurb: "在几何不变前提下重算时间律；可与 G9 插件对照。",
      keys: [
        "ok",
        "plugin",
        "duration_before_s",
        "duration_after_s",
        "duration_ratio",
        "trajectory",
      ],
    },
    "POST /api/gplus/modules/G3/run": {
      title: "G3 可执行门禁",
      blurb: "检查最近轨迹是否满足速度/加速度等可执行约束。",
      keys: ["ok", "module_id", "gate", "report", "ui_blurb"],
    },
    "POST /api/gplus/modules/G4/run": {
      title: "G4 Catalog 跑分",
      blurb: "固定场景集批量规划，汇总成功率与耗时门槛。",
      keys: ["ok", "module_id", "gate", "report", "summary", "trials"],
    },
    "POST /api/gplus/modules/G6/run": {
      title: "G6 规划诊断",
      blurb: "对最近规划给原因码与参数冻结包，可选换种重试。",
      keys: ["ok", "module_id", "gate", "reason_codes", "plan_params", "retry_chain"],
    },
    "POST /api/gplus/modules/G7/run": {
      title: "G7 段模板",
      blurb: "生成接近/过程/撤离段，并可写回起终点。",
      keys: ["ok", "module_id", "segments", "apply_to_form", "contract_version"],
    },
    "POST /api/gplus/modules/G9/run": {
      title: "G9 TOPP 插件",
      blurb: "对 last_trajectory 做 TOPP-lite 重赋时或恢复基线。",
      keys: [
        "ok",
        "module_id",
        "gate",
        "plugin",
        "duration_before_s",
        "duration_after_s",
        "geometry_fixed",
      ],
    },
    "POST /api/gplus/modules/G1/analyze": {
      title: "G1 交卷分析",
      blurb: "用 Client 提交的 measured 与名义轨迹算跟踪误差；服务端不伪造采数。",
      keys: ["ok", "module_id", "gate", "report", "materials"],
    },
    "POST /api/gplus/modules/G2/analyze": {
      title: "G2 剧本对照",
      blurb: "对照注入剧本期望停因与观测状态。",
      keys: ["ok", "module_id", "gate", "report", "materials"],
    },
    "POST /api/gplus/modules/G5/analyze": {
      title: "G5 标定残差",
      blurb: "FK/TCP 模型与实测示教点残差分析。",
      keys: ["ok", "module_id", "gate", "report", "materials"],
    },
    "POST /api/gplus/modules/G11/analyze": {
      title: "G11 动力学辨识",
      blurb: "对 Client 提交的 (q,qd,qdd,τ) 做 OLS/RLS 并可选落盘。",
      keys: ["ok", "module_id", "gate", "identification", "residual_rms", "persisted_to"],
    },
    "POST /api/ec616/pull-run": {
      title: "EC616 拉模式执行",
      blurb: "Client 本地下发/模拟执行并回传 measured；默认可 dry_run。",
      keys: ["ok", "dry_run", "execution", "analyze", "safety", "stop_reason"],
    },
    "GET /api/r8/status": {
      title: "R8 状态",
      blurb: "MoveIt 旁路是否可用、工作空间与 ROS 相关状态。",
      keys: ["ok", "available", "ros", "workspace", "blocked_reason"],
    },
    "POST /api/r8/plan": {
      title: "R8 无头规划",
      blurb: "在 Linux+ROS 上走 MoveIt/OMPL；Windows 上多为契约/错误指引。",
      keys: ["ok", "path", "planning_time", "message", "error"],
    },
  };

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function opKeyFromCall(call) {
    if (!call) return "";
    var method = String(call.method || "GET").toUpperCase();
    var path = String(call.path || call.openapi_op || "");
    if (call.openapi_op && String(call.openapi_op).indexOf(" ") > 0) {
      return String(call.openapi_op);
    }
    // normalize /api/gplus/modules/G3/run style
    path = path.split("?")[0];
    path = path.replace(
      /\/api\/gplus\/modules\/G(\d+)\//,
      "/api/gplus/modules/G$1/"
    );
    path = path.replace(
      /\/sessions\/[^/]+/,
      "/sessions/{session_id}"
    );
    path = path.replace(/\/profiles\/[^/]+/, "/profiles/{profile_id}");
    path = path.replace(/\/recipes\/[^/]+/, "/recipes/{recipe_id}");
    if (path && path.charAt(0) !== "/") path = "/" + path;
    if (path.indexOf("/api/") !== 0 && path.indexOf("http") === 0) {
      try {
        path = new URL(path).pathname;
      } catch (e) {}
    }
    return method + " " + path;
  }

  function metaFor(key) {
    return FIELD_META[key] || null;
  }

  function formatValue(key, value, meta) {
    if (value == null) return "—";
    var fmt = (meta && meta.format) || "";
    if (fmt === "ms" && typeof value === "number")
      return Number(value).toFixed(0) + " ms";
    if (fmt === "s" && typeof value === "number")
      return Number(value).toFixed(3) + " s";
    if (fmt === "deg" && typeof value === "number")
      return Number(value).toFixed(3) + " °";
    if (fmt === "path" && Array.isArray(value)) {
      var dof = Array.isArray(value[0]) ? value[0].length : "?";
      return value.length + " 个路点 × " + dof + " 关节 (rad)";
    }
    if (fmt === "trajectory" && value && typeof value === "object") {
      var n =
        value.n_samples != null
          ? value.n_samples
          : Array.isArray(value.samples)
            ? value.samples.length
            : "?";
      var dur = value.duration_s != null ? Number(value.duration_s).toFixed(3) + "s" : "—";
      return "采样 " + n + " · 时长 " + dur + (value.method ? " · " + value.method : "");
    }
    if (fmt === "array" && Array.isArray(value))
      return "数组，共 " + value.length + " 项";
    if (fmt === "object" && value && typeof value === "object") {
      var keys = Object.keys(value);
      return (
        "对象，字段 " +
        keys.slice(0, 8).join(", ") +
        (keys.length > 8 ? "…" : "")
      );
    }
    if (typeof value === "boolean") return value ? "true（是）" : "false（否）";
    if (typeof value === "number") {
      if (!isFinite(value)) return String(value);
      if (Math.abs(value) >= 1000 || String(value).indexOf(".") === -1)
        return String(value);
      return Number(value).toFixed(4).replace(/\.?0+$/, "");
    }
    if (typeof value === "string") {
      return value.length > 160 ? value.slice(0, 160) + "…" : value;
    }
    if (Array.isArray(value)) return "数组，共 " + value.length + " 项";
    if (typeof value === "object") {
      try {
        var s = JSON.stringify(value);
        return s.length > 120 ? s.slice(0, 120) + "…" : s;
      } catch (e) {
        return String(value);
      }
    }
    return String(value);
  }

  function pickPayloadRoot(payload) {
    if (!payload || typeof payload !== "object") return payload;
    // unwrap common Client envelopes when visualizing response_json already
    return payload;
  }

  function collectHighlightKeys(op, payload) {
    var profile = OP_PROFILES[op];
    var keys = [];
    var seen = {};
    function add(k) {
      if (!k || seen[k]) return;
      if (payload && Object.prototype.hasOwnProperty.call(payload, k)) {
        seen[k] = 1;
        keys.push(k);
      }
    }
    if (profile && profile.keys) profile.keys.forEach(add);
    [
      "ok",
      "success",
      "gate",
      "module_id",
      "ui_blurb",
      "error",
      "message",
      "algorithm",
      "job_id",
      "path",
      "trajectory",
      "dof",
      "profile_id",
      "dry_run",
      "stop_reason",
      "persisted_to",
      "history_run_id",
    ].forEach(add);
    if (payload && payload.report && typeof payload.report === "object") {
      ["gate", "ui_blurb", "summary", "reason_codes"].forEach(function (k) {
        if (Object.prototype.hasOwnProperty.call(payload.report, k) && !seen["report." + k]) {
          // show nested via report card; also surface gate at top if missing
          if (k === "gate" && payload.gate == null) add("gate");
        }
      });
      if (!seen.report) add("report");
    }
    return keys;
  }

  function inferVerdict(payload, call) {
    var ok = null;
    if (payload && typeof payload === "object") {
      if (typeof payload.ok === "boolean") ok = payload.ok;
      else if (typeof payload.success === "boolean") ok = payload.success;
      else if (payload.gate) {
        var g = String(payload.gate).toUpperCase();
        if (g === "PASS" || g === "OK" || g === "WARN" || g === "DIAGNOSED" || g === "RESTORED")
          ok = true;
        else if (g === "REJECT" || g === "FAIL") ok = false;
      } else if (payload.report && payload.report.gate) {
        var g2 = String(payload.report.gate).toUpperCase();
        if (g2 === "PASS" || g2 === "OK" || g2 === "WARN" || g2 === "DIAGNOSED")
          ok = true;
        else if (g2 === "REJECT" || g2 === "FAIL") ok = false;
      }
    }
    if (ok == null && call && typeof call.ok === "boolean") ok = call.ok;
    return ok;
  }

  function buildNarrative(op, payload, call, profile) {
    var parts = [];
    if (profile) {
      parts.push(profile.blurb);
    } else if (op) {
      parts.push("本步调用了 " + op + "。");
    } else {
      parts.push("以下为本次返回的结构化结果。");
    }
    if (payload && typeof payload === "object") {
      var blurb =
        payload.ui_blurb ||
        (payload.report && payload.report.ui_blurb) ||
        payload.message ||
        "";
      if (blurb) parts.push(String(blurb));
      if (payload.error) parts.push("错误：" + String(payload.error));
      if (payload.success === true && Array.isArray(payload.path)) {
        parts.push(
          "已找到几何路径 " +
            payload.path.length +
            " 个路点" +
            (payload.algorithm ? "（" + payload.algorithm + "）" : "") +
            "。"
        );
      }
      if (payload.success === false) {
        parts.push("规划未成功，请检查场景障碍、起终点可达性或超时设置。");
      }
      if (payload.dry_run === true) {
        parts.push("当前为 dry_run：未连接真机，数据可能为模拟。");
      }
      if (payload.geometry_fixed || (payload.report && payload.report.geometry_fixed)) {
        parts.push("几何路径保持不变，仅时间律可能已更新。");
      }
    }
    if (call) {
      parts.push(
        "HTTP " +
          (call.status != null ? call.status : "—") +
          " · " +
          (call.elapsed_ms != null ? Math.round(call.elapsed_ms) + " ms" : "—")
      );
    }
    return parts.filter(Boolean).join(" ");
  }

  function fieldCard(key, value, nestedPrefix) {
    var meta = metaFor(key) || {
      label: key,
      meaning: "未单独建档的字段；完整含义见「原始 JSON」或 docs/API结果字段说明.md。",
    };
    var displayKey = nestedPrefix ? nestedPrefix + key : key;
    var tone = "";
    if (key === "ok" || key === "success") tone = value ? "ok" : "fail";
    if (key === "gate") {
      var g = String(value || "").toUpperCase();
      tone =
        g === "PASS" || g === "OK" || g === "WARN" || g === "DIAGNOSED" || g === "RESTORED"
          ? "ok"
          : g === "REJECT" || g === "FAIL"
            ? "fail"
            : "";
    }
    return (
      '<article class="rx-field' +
      (tone ? " is-" + tone : "") +
      '">' +
      '<header class="rx-field-head">' +
      '<span class="rx-field-label">' +
      esc(meta.label) +
      "</span>" +
      '<code class="rx-field-key">' +
      esc(displayKey) +
      "</code>" +
      "</header>" +
      '<div class="rx-field-value">' +
      esc(formatValue(key, value, meta)) +
      "</div>" +
      '<p class="rx-field-meaning">' +
      esc(meta.meaning) +
      "</p>" +
      "</article>"
    );
  }

  function render(payload, call, opts) {
    opts = opts || {};
    payload = pickPayloadRoot(payload);
    var op = opKeyFromCall(call) || opts.op || "";
    // fuzzy match gplus module run
    if (!OP_PROFILES[op] && call && call.path) {
      var m = String(call.path).match(/\/api\/gplus\/modules\/(G\d+)\/(run|analyze)/);
      if (m) op = "POST /api/gplus/modules/" + m[1] + "/" + m[2];
      if (!OP_PROFILES[op] && /\/api\/ec616\/pull-run/.test(String(call.path)))
        op = "POST /api/ec616/pull-run";
    }
    var profile = OP_PROFILES[op] || null;
    var verdict = inferVerdict(payload, call);
    var title = (profile && profile.title) || opts.title || "接口返回说明";
    var narrative = buildNarrative(op, payload, call, profile);

    var headClass =
      verdict === true ? "ok" : verdict === false ? "fail" : "";
    var headBadge =
      verdict === true ? "通过" : verdict === false ? "未通过" : "结果";

    var html = "";
    html += '<section class="rx-panel" aria-label="结果说明">';
    html +=
      '<div class="rx-verdict' +
      (headClass ? " " + headClass : "") +
      '">' +
      '<div class="rx-verdict-badge">' +
      esc(headBadge) +
      "</div>" +
      '<div class="rx-verdict-main">' +
      '<div class="rx-verdict-title">' +
      esc(title) +
      (op ? ' <span class="rx-op">' + esc(op) + "</span>" : "") +
      "</div>" +
      '<p class="rx-verdict-body">' +
      esc(narrative) +
      "</p>" +
      "</div></div>";

    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      var keys = collectHighlightKeys(op, payload);
      // also surface report.gate / report.ui_blurb as cards if present
      var cards = [];
      keys.forEach(function (k) {
        cards.push(fieldCard(k, payload[k]));
      });
      if (payload.report && typeof payload.report === "object") {
        ["gate", "ui_blurb", "require_executable", "contract_version"].forEach(
          function (rk) {
            if (payload.report[rk] != null && keys.indexOf(rk) < 0) {
              cards.push(fieldCard(rk, payload.report[rk], "report."));
            }
          }
        );
      }
      if (payload.execution && typeof payload.execution === "object") {
        ["measured", "n_commands", "faults"].forEach(function (ek) {
          if (payload.execution[ek] != null) {
            cards.push(fieldCard(ek, payload.execution[ek], "execution."));
          }
        });
      }
      if (payload.tracking && typeof payload.tracking === "object") {
        Object.keys(payload.tracking).slice(0, 6).forEach(function (tk) {
          cards.push(fieldCard(tk, payload.tracking[tk], "tracking."));
        });
      }
      if (cards.length) {
        html += '<div class="rx-fields-title">关键字段解读</div>';
        html += '<div class="rx-fields">' + cards.join("") + "</div>";
      }
    } else if (payload != null) {
      html +=
        '<div class="rx-fields"><article class="rx-field"><header class="rx-field-head">' +
        '<span class="rx-field-label">原始值</span></header>' +
        '<div class="rx-field-value">' +
        esc(formatValue("value", payload, null)) +
        "</div></article></div>";
    }

    html +=
      '<p class="rx-footnote muted">字段释义见仓库 <code>docs/API结果字段说明.md</code>；完整响应在「原始 JSON」页签。</p>';
    html += "</section>";
    return html;
  }

  function labelForKey(key) {
    var m = metaFor(key);
    return m ? m.label + " (" + key + ")" : key;
  }

  global.ArmClientResultExplain = {
    render: render,
    fieldMeta: FIELD_META,
    opProfiles: OP_PROFILES,
    labelForKey: labelForKey,
    formatValue: formatValue,
    opKeyFromCall: opKeyFromCall,
  };
})(window);
