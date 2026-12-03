/** Feature recipes: multi-API compositions (step-by-step or one-shot). */
(function (global) {
  "use strict";

  var EC616_START = [
    3.11804816198, -2.044827751637, 2.061949431599, -1.47262155637,
    1.569749129244, -0.047088983219,
  ];
  var EC616_GOAL = [
    3.178000221786, -2.180509647687, 1.852195762094, -1.517022732541,
    1.453126228625, -0.209177710852,
  ];
  // Dual-wall R5/R9 compare demo (keep in sync with arm config/examples/ec616).
  var EC616_R5_DEMO_START = [2.28624, -2.12658, 1.66393, -1.65629, 1.30951, -0.11071];
  var EC616_R5_DEMO_GOAL = [4.06453, -1.68556, 1.8265, -1.86809, 1.15855, -0.00759];
  // R3 lab sample from a successful live plan/execute (J1 ≈ +0.3 rad).
  var EC616_R3_START = [
    2.697832, -2.087444, 1.89672, -1.450405, 1.519938, 0.039729,
  ];
  var EC616_R3_GOAL = [
    2.997832, -2.087444, 1.89672, -1.450405, 1.519938, 0.039729,
  ];
  // Scalar limits (API accepts float | list); easier than editing rad×6 JSON.
  var EC616_R3_V = 0.4;
  var EC616_R3_A = 0.5;
  var EC616_R3_J = 5;
  // Keep in sync with arm config/examples/ec616/scenes/catalog.yaml
  var EC616_G4_SCENES = [
    "empty",
    "dual_wall",
    "narrow_gate",
    "chicane",
    "slot_maze",
    "labyrinth",
  ];

  // Keep in sync with arm_planner.dynamics.excitation._INTENSITY_PRESETS.
  var G11_INTENSITY_LEVELS = ["weak", "medium", "strong", "max", "custom"];
  var G11_INTENSITY_LABELS = {
    weak: "弱",
    medium: "中",
    strong: "强（推荐）",
    max: "最强",
    custom: "自定义",
  };
  var G11_INTENSITY_TITLES = {
    weak: "小行程慢扫+双频，首次摸底 / 近奇异时用",
    medium: "紧凑行程实验室默认：双频 + 加长采样",
    strong: "推荐辨识：小行程+抬高 ω/双频/时长，改善 I 可辨性",
    max: "同级行程加长采样；可执行封顶（不再靠大摆幅）",
    custom: "手动填写 amp/ω/v/a/duration；服务端不再用档位覆盖",
  };
  var G11_INTENSITY_PRESETS = {
    weak: {
      amplitude_rad: [0.1, 0.07, 0.07, 0.08, 0.06, 0.06],
      omega_rad_s: [1.15, 1.05, 1.0, 1.25, 1.05, 1.4],
      v_max: 0.18,
      a_max: 0.28,
      duration_s: 6.0,
    },
    medium: {
      amplitude_rad: [0.14, 0.09, 0.09, 0.1, 0.08, 0.08],
      omega_rad_s: [1.75, 1.65, 1.6, 1.9, 1.55, 2.05],
      v_max: 0.42,
      a_max: 0.75,
      duration_s: 7.0,
    },
    strong: {
      amplitude_rad: [0.17, 0.13, 0.13, 0.12, 0.09, 0.09],
      omega_rad_s: [2.2, 2.1, 2.05, 2.35, 2.0, 2.5],
      v_max: 0.55,
      a_max: 1.15,
      duration_s: 9.0,
    },
    max: {
      amplitude_rad: [0.19, 0.12, 0.12, 0.13, 0.1, 0.1],
      omega_rad_s: [2.4, 2.3, 2.25, 2.55, 2.2, 2.7],
      v_max: 0.65,
      a_max: 1.35,
      duration_s: 10.0,
    },
  };

  function applyG11Intensity(params, intensity) {
    var key = String(intensity || "").trim().toLowerCase();
    if (!params || typeof params !== "object") return params;
    params.intensity = key || "custom";
    if (!key || key === "custom") return params;
    var preset = G11_INTENSITY_PRESETS[key];
    if (!preset) return params;
    params.amplitude_rad = clone(preset.amplitude_rad);
    params.omega_rad_s = clone(preset.omega_rad_s);
    params.v_max = preset.v_max;
    params.a_max = preset.a_max;
    params.duration_s = preset.duration_s;
    return params;
  }

  // Desk clearance: raise TCP Z ≈80mm with tiny XY drift (FK-tuned on elite_ec616).
  // Does not change amp/ω — ID excitation strength unchanged.
  var G11_CENTER_LIFT_DQ = [0, -0.02, -0.14, 0, 0, 0];

  function g11LiftCenter(q) {
    var c = clone(q || EC616_START);
    var i;
    for (i = 0; i < 6; i++) {
      c[i] = Number(c[i]) + (G11_CENTER_LIFT_DQ[i] || 0);
    }
    return c;
  }

  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function isPlainObject(v) {
    return v && typeof v === "object" && !Array.isArray(v);
  }

  function deepMerge(base, over) {
    if (over == null) return clone(base);
    if (!isPlainObject(base) || !isPlainObject(over)) return clone(over);
    var out = clone(base);
    Object.keys(over).forEach(function (k) {
      if (isPlainObject(out[k]) && isPlainObject(over[k]))
        out[k] = deepMerge(out[k], over[k]);
      else out[k] = clone(over[k]);
    });
    return out;
  }

  function setByPath(obj, path, value) {
    var parts = String(path).split(".");
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      var p = parts[i];
      if (!isPlainObject(cur[p])) cur[p] = {};
      cur = cur[p];
    }
    cur[parts[parts.length - 1]] = value;
  }

  function getByPath(obj, path) {
    var parts = String(path).split(".");
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur == null) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  /**
   * Field: { key, label, type: string|number|boolean|json|select, options?, hint? }
   * defaults: object | (ctx, opts) => object
   */
  var RECIPES = [
    {
      id: "ec616_r1_pull",
      title: "EC616 拉模式闭环 (R1)",
      summary:
        "加载 elite_ec616 → 规划 → 导出 ec616_tt → 本机 TT 执行（默认 dry_run，含 R2 安全门闩）→ analyze。每步参数可表单/Raw JSON 编辑。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          hint: "Planner load-profile",
          kind: "openapi",
          defaults: { id: "elite_ec616" },
          fields: [
            { key: "id", label: "构型 id", type: "select", options: ["elite_ec616", "elite_cs66", "demo_6r"] },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.start_q = profile.start_q;
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.goal_q = profile.goal_q;
          },
        },
        {
          id: "plan",
          title: "② 规划路径",
          op: "POST /api/plan/run",
          hint: "起终点与规划参数均可改",
          kind: "openapi",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_START),
              goal: ctx.goal_q || clone(EC616_GOAL),
              params: {
                algorithm: "bi_rrt",
                seed: 7,
                max_iterations: 8000,
                timeout_s: 60,
                extra: { path_optimize: true, goal_bias: 0.25 },
              },
            };
          },
          fields: [
            { key: "start", label: "起点 start (rad×6)", type: "json", syncJoints: true },
            { key: "goal", label: "终点 goal (rad×6)", type: "json", syncJoints: true },
            {
              key: "params.algorithm",
              label: "算法",
              type: "select",
              options: ["bi_rrt", "rrt", "rrt_star", "informed_rrt_star", "prm", "apf", "apf_rrt", "astar"],
            },
            { key: "params.seed", label: "seed", type: "number" },
            { key: "params.max_iterations", label: "max_iterations", type: "number" },
            { key: "params.timeout_s", label: "timeout_s", type: "number" },
            {
              key: "params.extra.path_optimize",
              label: "R5 path_optimize",
              type: "boolean",
              hint: "定时前路径几何优化（短路/光滑/势场）",
            },
          ],
        },
        {
          id: "export",
          title: "③ 导出 EC 契约",
          op: "POST /api/execution/export",
          hint: "adapter / TT 参数",
          kind: "openapi",
          defaults: {
            adapter_id: "ec616_tt",
            max_commands: 20000,
            require_executable: false,
          },
          fields: [
            {
              key: "adapter_id",
              label: "adapter_id",
              type: "select",
              options: ["ec616_tt", "cs66_servoj", "cs66_trajectory"],
            },
            { key: "max_commands", label: "max_commands", type: "number" },
            { key: "tt_t", label: "tt_t (s，可选)", type: "number" },
            { key: "max_delta_deg", label: "max_delta_deg（可选）", type: "number" },
            { key: "require_executable", label: "require_executable", type: "boolean" },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || {};
            ctx.commands = p.commands || [];
            ctx.nominal = p.nominal || [];
            ctx.export = p;
          },
        },
        {
          id: "pull",
          title: "④ 执行 + 评分",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          hint: "真机：顶栏勾选「真机执行」+ 侧栏连接并 Arm；取消 dry_run。复用已连接会话。",
          defaults: function (ctx, opts) {
            var body = {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: !opts.live,
              analyze: true,
              adapter_id: "ec616_tt",
              e_max_deg: 8,
              fault_debounce: 8,
              monitor_stale_s: 0.5,
              tt_overrun_s: 2.0,
              tt_lead_samples: 6,
              commands: ctx.commands || null,
            };
            if (opts.robot_ip) body.robot_ip = opts.robot_ip;
            return body;
          },
          fields: [
            {
              key: "dry_run",
              label: "dry_run（勾选=仿真不写真机）",
              type: "boolean",
              hint: "真机请取消勾选，或勾选顶栏「真机执行」",
            },
            { key: "analyze", label: "analyze", type: "boolean" },
            { key: "adapter_id", label: "adapter_id", type: "string" },
            { key: "robot_ip", label: "robot_ip（可空=用侧栏已连接 IP）", type: "string" },
            {
              key: "e_max_deg",
              label: "e_max_deg（跟踪误差阈值°）",
              type: "number",
              hint: "真机建议 6–10；过紧易 TRACKING_LAG（与 tt_t=8ms 无关）",
            },
            { key: "fault_debounce", label: "fault_debounce", type: "number" },
            { key: "monitor_stale_s", label: "monitor_stale_s", type: "number" },
            {
              key: "tt_overrun_s",
              label: "tt_overrun_s（落后容差秒）",
              type: "number",
              hint: "墙钟落后规划超过该值 → TT_OVERRUN；真机建议 1–3",
            },
            {
              key: "tt_lead_samples",
              label: "tt_lead_samples（缓冲超前点数）",
              type: "number",
              hint: "透传缓冲超前 ×tt_t；默认 6",
            },
            { key: "timeout_s", label: "timeout_s", type: "number" },
            { key: "commands", label: "commands（可 Raw 编辑）", type: "json" },
          ],
          after: function (ctx, data) {
            ctx.pull = data;
            ctx.report = data && data.report;
          },
        },
      ],
    },
    {
      id: "ec616_r3_exec",
      title: "EC616 可执行性单测 (R3)",
      paramsVersion: "2026-12-02-r3deg",
      summary:
        "真机导出前静态体检。起终点按「度」编辑；限幅用单个数字。流程：规划短段 → L1 → L2 TT → 故意收紧自检 → 可执行才 export。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          hint: "载入 elite_ec616；随后②会带上预置短段起终点",
          defaults: { id: "elite_ec616" },
          fields: [
            {
              key: "id",
              label: "构型",
              type: "select",
              options: ["elite_ec616", "elite_cs66", "demo_6r"],
              hint: "R3 请保持 elite_ec616",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            ctx.start_q = clone(EC616_R3_START);
            ctx.goal_q = clone(EC616_R3_GOAL);
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.profile_start_q = profile.start_q;
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.profile_goal_q = profile.goal_q;
          },
        },
        {
          id: "plan",
          title: "② 规划短路径",
          op: "POST /api/plan/run",
          kind: "openapi",
          hint: "表单里起终点是「度」；提交时自动换成 rad。默认短段约 J1 +17°",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_R3_START),
              goal: ctx.goal_q || clone(EC616_R3_GOAL),
              store: true,
              params: {
                algorithm: "bi_rrt",
                seed: 7,
                max_iterations: 8000,
                timeout_s: 60,
                extra: { path_optimize: true },
              },
            };
          },
          paramActions: [
            {
              id: "preset_segment",
              label: "恢复预置短段",
              apply: function (params) {
                params.start = clone(EC616_R3_START);
                params.goal = clone(EC616_R3_GOAL);
                params.store = true;
              },
            },
            {
              id: "goal_plus_j1",
              label: "终点 = 起点 + J1 17°",
              apply: function (params) {
                var s = Array.isArray(params.start)
                  ? params.start.slice()
                  : clone(EC616_R3_START);
                params.start = s;
                params.goal = s.map(function (x, i) {
                  return i === 0 ? x + 0.3 : x;
                });
              },
            },
          ],
          fields: [
            {
              key: "start",
              label: "起点 (°×6)",
              type: "joints_deg",
              syncJoints: true,
              hint: "格式 [J1,J2,…J6] 单位度；「同步」读真机",
              presets: [
                { label: "预置起点", value: clone(EC616_R3_START) },
              ],
            },
            {
              key: "goal",
              label: "终点 (°×6)",
              type: "joints_deg",
              syncJoints: true,
              hint: "格式同上；可用上方「终点 = 起点 + J1 17°」",
              presets: [
                { label: "预置终点", value: clone(EC616_R3_GOAL) },
              ],
            },
            {
              key: "params.algorithm",
              label: "规划算法",
              type: "select",
              options: ["bi_rrt", "rrt", "rrt_star", "apf_rrt"],
              hint: "短段无障时 bi_rrt 通常直连",
            },
            {
              key: "params.seed",
              label: "随机种子",
              type: "number",
              step: 1,
              hint: "复现实验用",
            },
            {
              key: "params.timeout_s",
              label: "规划超时 (s)",
              type: "number",
              step: 1,
              min: 1,
            },
            {
              key: "params.extra.path_optimize",
              label: "路径几何优化 (R5)",
              type: "boolean",
              hint: "建议开",
            },
            {
              key: "store",
              label: "写入 last 轨迹",
              type: "boolean",
              hint: "必须开，后续步骤依赖",
            },
          ],
        },
        {
          id: "l1",
          title: "③ L1 运动学限幅",
          op: "POST /api/plan/last/trajectory/executability",
          kind: "openapi",
          expectBodyOk: true,
          hint: "填一个数字即可（应用到全部关节）。要 per-joint 请改 Raw JSON 为数组",
          defaults: {
            v_lim: EC616_R3_V,
            a_lim: EC616_R3_A,
            j_lim: EC616_R3_J,
            tol_frac: 0.02,
            strict_jerk: false,
          },
          paramActions: [
            {
              id: "soft_limits",
              label: "实验室软限幅 0.4/0.5/5",
              apply: function (params) {
                params.v_lim = EC616_R3_V;
                params.a_lim = EC616_R3_A;
                params.j_lim = EC616_R3_J;
                params.tol_frac = 0.02;
                params.strict_jerk = false;
              },
            },
          ],
          fields: [
            {
              key: "v_lim",
              label: "速度上限 v (rad/s)",
              type: "number",
              step: 0.05,
              min: 0.01,
              placeholder: "0.4",
              hint: "≈23°/s；真机短段推荐 0.3–0.5",
              presets: [
                { label: "0.3", value: 0.3 },
                { label: "0.4", value: 0.4 },
                { label: "1.0", value: 1.0 },
              ],
            },
            {
              key: "a_lim",
              label: "加速度上限 a (rad/s²)",
              type: "number",
              step: 0.05,
              min: 0.01,
              placeholder: "0.5",
              hint: "过大易有撞击感；推荐 0.4–0.6",
              presets: [
                { label: "0.4", value: 0.4 },
                { label: "0.5", value: 0.5 },
                { label: "2.0", value: 2.0 },
              ],
            },
            {
              key: "j_lim",
              label: "加加速度 j (rad/s³)",
              type: "number",
              step: 0.5,
              min: 0,
              placeholder: "5",
              presets: [
                { label: "5", value: 5 },
                { label: "15", value: 15 },
              ],
            },
            {
              key: "tol_frac",
              label: "相对容差",
              type: "number",
              step: 0.01,
              min: 0,
              max: 0.5,
              hint: "峰值可到 limit×(1+tol)",
            },
            {
              key: "strict_jerk",
              label: "jerk 超限算失败",
              type: "boolean",
              hint: "关=仅警告",
            },
          ],
          after: function (ctx, data) {
            ctx.l1 = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "l2",
          title: "④ L2 EC616 TT 方言",
          op: "POST /api/execution/executability",
          kind: "openapi",
          expectBodyOk: true,
          hint: "重点改 TT 三参数；运动限幅默认与③相同",
          defaults: {
            adapter_id: "ec616_tt",
            include_tt: true,
            v_lim: EC616_R3_V,
            a_lim: EC616_R3_A,
            j_lim: EC616_R3_J,
            tol_frac: 0.02,
            strict_jerk: false,
            tt_t: 0.008,
            max_delta_deg: 2.0,
            stream_max_rad_s: 0.5,
          },
          paramActions: [
            {
              id: "tt_live",
              label: "真机 TT 常用 8ms / 2° / 0.5",
              apply: function (params) {
                params.adapter_id = "ec616_tt";
                params.include_tt = true;
                params.tt_t = 0.008;
                params.max_delta_deg = 2.0;
                params.stream_max_rad_s = 0.5;
                params.v_lim = EC616_R3_V;
                params.a_lim = EC616_R3_A;
                params.j_lim = EC616_R3_J;
              },
            },
          ],
          fields: [
            {
              key: "adapter_id",
              label: "执行适配器",
              type: "select",
              options: ["ec616_tt", "cs66_servoj", "cs66_trajectory"],
            },
            {
              key: "include_tt",
              label: "启用 TT 重采样检查",
              type: "boolean",
              hint: "R3 请保持开",
            },
            {
              key: "tt_t",
              label: "TT 周期 (s)",
              type: "number",
              step: 0.001,
              min: 0.004,
              hint: "Elite 标准 0.008 = 8ms",
              presets: [
                { label: "8ms", value: 0.008 },
                { label: "16ms", value: 0.016 },
              ],
            },
            {
              key: "max_delta_deg",
              label: "单步最大 |Δq| (°)",
              type: "number",
              step: 0.1,
              min: 0.05,
              presets: [
                { label: "1°", value: 1 },
                { label: "2°", value: 2 },
                { label: "3°", value: 3 },
              ],
            },
            {
              key: "stream_max_rad_s",
              label: "流速率上限 (rad/s)",
              type: "number",
              step: 0.05,
              min: 0.05,
              presets: [
                { label: "0.4", value: 0.4 },
                { label: "0.5", value: 0.5 },
                { label: "1.0", value: 1.0 },
              ],
            },
            {
              key: "v_lim",
              label: "速度上限 v (rad/s)",
              type: "number",
              step: 0.05,
              hint: "一般与③相同",
            },
            {
              key: "a_lim",
              label: "加速度上限 a (rad/s²)",
              type: "number",
              step: 0.05,
            },
          ],
          after: function (ctx, data) {
            ctx.l2 = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "tight",
          title: "⑤ 故意收紧限幅（应失败）",
          op: "POST /api/plan/last/trajectory/executability",
          kind: "openapi",
          expectBodyOk: false,
          hint: "把 v/a 收到几乎为 0，确认门闩会报失败；本步「失败」才算通过",
          defaults: {
            v_lim: 0.000001,
            a_lim: 0.000001,
            tol_frac: 0,
            strict_jerk: false,
          },
          fields: [
            {
              key: "v_lim",
              label: "速度上限 v (rad/s)",
              type: "number",
              step: 0.000001,
              hint: "保持极小以触发 VEL_LIMIT",
            },
            {
              key: "a_lim",
              label: "加速度上限 a (rad/s²)",
              type: "number",
              step: 0.000001,
              hint: "一并收紧，避免只踩速度",
            },
            {
              key: "tol_frac",
              label: "相对容差",
              type: "number",
              step: 0.01,
              hint: "自检时建议 0",
            },
          ],
          after: function (ctx, data) {
            ctx.tight = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "export_gate",
          title: "⑥ 可执行才导出",
          op: "POST /api/execution/export",
          kind: "openapi",
          expectBodyOk: true,
          hint: "require_executable=true：用正常 TT 限幅再检一次；通过才吐出 commands",
          defaults: {
            adapter_id: "ec616_tt",
            max_commands: 20000,
            require_executable: true,
            tt_t: 0.008,
            max_delta_deg: 2.0,
            stream_max_rad_s: 0.5,
          },
          fields: [
            {
              key: "adapter_id",
              label: "执行适配器",
              type: "select",
              options: ["ec616_tt", "cs66_servoj", "cs66_trajectory"],
            },
            {
              key: "require_executable",
              label: "要求可执行才导出",
              type: "boolean",
              hint: "R3 门闩核心；请保持开",
            },
            {
              key: "tt_t",
              label: "TT 周期 (s)",
              type: "number",
              step: 0.001,
              hint: "与④一致",
            },
            {
              key: "max_delta_deg",
              label: "单步最大 |Δq| (°)",
              type: "number",
              step: 0.1,
            },
            {
              key: "stream_max_rad_s",
              label: "流速率上限 (rad/s)",
              type: "number",
              step: 0.05,
            },
            {
              key: "max_commands",
              label: "返回命令条数上限",
              type: "number",
              step: 100,
              hint: "实验室短段 20000 足够",
            },
          ],
          after: function (ctx, data) {
            ctx.export = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
      ],
    },
    {
      id: "ec616_r4_hil",
      title: "EC616 HIL 回归 (R4)",
      summary:
        "白盒逐步：场景 → 规划 → 可执行性 → export → 注入拉流。每步参数表单/Raw JSON 可改。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          defaults: { id: "elite_ec616" },
          fields: [
            { key: "id", label: "构型 id", type: "select", options: ["elite_ec616", "elite_cs66", "demo_6r"] },
          ],
        },
        {
          id: "hil_scene",
          title: "② 取固定障碍场景",
          kind: "local",
          localMethod: "GET",
          localPath: "/api/ec616/hil/scene",
          defaults: {},
          fields: [],
          after: function (ctx, data) {
            ctx.scene = data.scene;
            ctx.start_q = data.start_q;
            ctx.goal_q = data.goal_q;
            ctx.hil_seed = data.seed;
          },
        },
        {
          id: "put_scene",
          title: "③ 写入场景",
          op: "PUT /api/scene",
          kind: "openapi",
          defaults: function (ctx) {
            return ctx.scene || { frame: "world", obstacles: [] };
          },
          fields: [
            { key: "collision_mode", label: "collision_mode", type: "select", options: ["mesh", "aabb", "sphere_approx"] },
            { key: "check_self_collision", label: "check_self_collision", type: "boolean" },
            { key: "obstacles", label: "obstacles", type: "json" },
          ],
        },
        {
          id: "plan",
          title: "④ 规划（固定种子）",
          op: "POST /api/plan/run",
          kind: "openapi",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_START),
              goal: ctx.goal_q || clone(EC616_GOAL),
              params: {
                algorithm: "bi_rrt",
                seed: ctx.hil_seed || 7,
                max_iterations: 8000,
                timeout_s: 60,
                extra: { path_optimize: true },
              },
            };
          },
          fields: [
            { key: "start", label: "start", type: "json", syncJoints: true },
            { key: "goal", label: "goal", type: "json", syncJoints: true },
            { key: "params.algorithm", label: "algorithm", type: "string" },
            { key: "params.seed", label: "seed", type: "number" },
            { key: "params.max_iterations", label: "max_iterations", type: "number" },
            { key: "params.timeout_s", label: "timeout_s", type: "number" },
            {
              key: "params.extra.path_optimize",
              label: "R5 path_optimize",
              type: "boolean",
            },
          ],
        },
        {
          id: "executability",
          title: "⑤ 可执行性 L1+L2",
          op: "POST /api/execution/executability",
          kind: "openapi",
          defaults: { adapter_id: "ec616_tt", include_tt: true },
          fields: [
            { key: "adapter_id", label: "adapter_id", type: "string" },
            { key: "include_tt", label: "include_tt", type: "boolean" },
            { key: "tt_t", label: "tt_t", type: "number" },
            { key: "max_delta_deg", label: "max_delta_deg", type: "number" },
            { key: "stream_max_rad_s", label: "stream_max_rad_s", type: "number" },
          ],
        },
        {
          id: "export",
          title: "⑥ 导出 EC 契约",
          op: "POST /api/execution/export",
          kind: "openapi",
          defaults: {
            adapter_id: "ec616_tt",
            max_commands: 20000,
            require_executable: true,
          },
          fields: [
            { key: "adapter_id", label: "adapter_id", type: "string" },
            { key: "max_commands", label: "max_commands", type: "number" },
            { key: "require_executable", label: "require_executable", type: "boolean" },
            { key: "tt_t", label: "tt_t", type: "number" },
            { key: "max_delta_deg", label: "max_delta_deg", type: "number" },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || {};
            ctx.commands = p.commands || [];
            ctx.nominal = p.nominal || [];
          },
        },
        {
          id: "happy",
          title: "⑦ happy 拉流",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          expectStop: "DONE",
          defaults: function (ctx, opts) {
            var body = {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: !opts.live,
              analyze: true,
              adapter_id: "ec616_tt",
              commands: ctx.commands || null,
            };
            if (opts.robot_ip) body.robot_ip = opts.robot_ip;
            return body;
          },
          fields: [
            { key: "dry_run", label: "dry_run", type: "boolean" },
            { key: "analyze", label: "analyze", type: "boolean" },
            { key: "e_max_deg", label: "e_max_deg", type: "number" },
            { key: "fault_debounce", label: "fault_debounce", type: "number" },
            { key: "robot_ip", label: "robot_ip", type: "string" },
            { key: "commands", label: "commands", type: "json" },
          ],
        },
        {
          id: "exec_gate",
          title: "⑧ export 门闩（期望 409）",
          kind: "local",
          localPath: "/api/ec616/hil/export-gate",
          defaults: function (_ctx, opts) {
            return {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              adapter_id: "ec616_tt",
              stream_max_rad_s: 1e-9,
              max_delta_deg: 0.0001,
            };
          },
          fields: [
            { key: "adapter_id", label: "adapter_id", type: "string" },
            { key: "stream_max_rad_s", label: "stream_max_rad_s", type: "number" },
            { key: "max_delta_deg", label: "max_delta_deg", type: "number" },
          ],
        },
        {
          id: "mutate_max_delta",
          title: "⑨ 篡改命令 → MAX_DELTA",
          kind: "local",
          localPath: "/api/ec616/hil/mutate",
          defaults: function (ctx) {
            return { inject: "max_delta", commands: ctx.commands || [] };
          },
          fields: [
            {
              key: "inject",
              label: "inject",
              type: "select",
              options: ["max_delta", "soft_limit"],
            },
            { key: "commands", label: "commands", type: "json" },
          ],
          after: function (ctx, data) {
            ctx.commands_max_delta = data.commands;
          },
        },
        {
          id: "run_max_delta",
          title: "⑩ 拉流（期望 MAX_DELTA）",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          expectStop: "MAX_DELTA",
          defaults: function (ctx, opts) {
            return {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: true,
              analyze: true,
              adapter_id: "ec616_tt",
              commands: ctx.commands_max_delta || ctx.commands,
            };
          },
          fields: [
            { key: "dry_run", label: "dry_run", type: "boolean" },
            { key: "analyze", label: "analyze", type: "boolean" },
            { key: "commands", label: "commands", type: "json" },
          ],
        },
        {
          id: "mutate_soft",
          title: "⑪ 篡改命令 → SOFT_LIMIT",
          kind: "local",
          localPath: "/api/ec616/hil/mutate",
          defaults: function (ctx) {
            return { inject: "soft_limit", commands: ctx.commands || [] };
          },
          fields: [
            {
              key: "inject",
              label: "inject",
              type: "select",
              options: ["soft_limit", "max_delta"],
            },
            { key: "commands", label: "commands", type: "json" },
          ],
          after: function (ctx, data) {
            ctx.commands_soft = data.commands;
          },
        },
        {
          id: "run_soft",
          title: "⑫ 拉流（期望 SOFT_LIMIT）",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          expectStop: "SOFT_LIMIT",
          defaults: function (ctx, opts) {
            return {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: true,
              analyze: true,
              adapter_id: "ec616_tt",
              commands: ctx.commands_soft || ctx.commands,
            };
          },
          fields: [
            { key: "dry_run", label: "dry_run", type: "boolean" },
            { key: "commands", label: "commands", type: "json" },
          ],
        },
        {
          id: "run_tracking",
          title: "⑬ 拉流（期望 TRACKING_LAG）",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          expectStop: "TRACKING_LAG",
          defaults: function (ctx, opts) {
            return {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: true,
              analyze: true,
              adapter_id: "ec616_tt",
              commands: ctx.commands,
              e_max_deg: 0.5,
              fault_debounce: 2,
              tracking_bias_rad: 0.08,
            };
          },
          fields: [
            { key: "e_max_deg", label: "e_max_deg", type: "number" },
            { key: "fault_debounce", label: "fault_debounce", type: "number" },
            { key: "tracking_bias_rad", label: "tracking_bias_rad", type: "number" },
            { key: "dry_run", label: "dry_run", type: "boolean" },
            { key: "commands", label: "commands", type: "json" },
          ],
        },
        {
          id: "run_estop",
          title: "⑭ 拉流（期望 ESTOP）",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          expectStop: "ESTOP",
          defaults: function (ctx, opts) {
            return {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: true,
              analyze: true,
              adapter_id: "ec616_tt",
              commands: ctx.commands,
              inject_estop_at_s: 0.05,
            };
          },
          fields: [
            { key: "inject_estop_at_s", label: "inject_estop_at_s", type: "number" },
            { key: "dry_run", label: "dry_run", type: "boolean" },
            { key: "commands", label: "commands", type: "json" },
          ],
        },
      ],
    },
    {
      id: "ec616_r5_path",
      title: "EC616 路径几何优化 (R5)",
      summary:
        "规划时默认 path_optimize；再白盒调用 path-optimize 看长度/折角指标。改的是折线几何，不是再赋时。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          hint: "点「运行此步」；期望 elite_ec616 载入。失败：Planner 未连接。",
          defaults: { id: "elite_ec616" },
          fields: [{ key: "id", label: "profile id", type: "string" }],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.start_q = profile.start_q;
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.goal_q = profile.goal_q;
          },
        },
        {
          id: "plan_off",
          title: "② 规划（关闭 R5）",
          op: "POST /api/plan/run",
          hint: "对照基线：path_optimize=false",
          kind: "openapi",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_START),
              goal: ctx.goal_q || clone(EC616_GOAL),
              params: {
                algorithm: "bi_rrt",
                seed: 7,
                max_iterations: 8000,
                timeout_s: 60,
                extra: { path_optimize: false, shortcut_rounds: 48 },
              },
            };
          },
          fields: [
            { key: "start", label: "start", type: "json", syncJoints: true },
            { key: "goal", label: "goal", type: "json", syncJoints: true },
            { key: "params.seed", label: "seed", type: "number" },
            {
              key: "params.extra.path_optimize",
              label: "path_optimize",
              type: "boolean",
            },
            {
              key: "params.extra.shortcut_rounds",
              label: "shortcut_rounds",
              type: "number",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || {};
            ctx.baseline = {
              n: (p.metrics && p.metrics.n_waypoints) || (p.path && p.path.length),
              length: p.metrics && p.metrics.path_length,
              path: p.path,
            };
          },
        },
        {
          id: "optimize",
          title: "③ 白盒 path-optimize",
          op: "POST /api/plan/path-optimize",
          hint: "对最近路径做 R5；看 before/after 指标",
          kind: "openapi",
          defaults: {
            regenerate_trajectory: true,
            path_optimize: {
              shortcut_rounds: 64,
              smooth_passes: 4,
              clearance_passes: 2,
            },
          },
          fields: [
            {
              key: "regenerate_trajectory",
              label: "regenerate_trajectory",
              type: "boolean",
            },
            {
              key: "path_optimize",
              label: "path_optimize (dict)",
              type: "json",
            },
            { key: "path", label: "path（可选覆盖）", type: "json" },
          ],
          after: function (ctx, data) {
            ctx.r5 = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "report",
          title: "④ 读取 R5 报告",
          op: "GET /api/plan/last/path-optimize",
          kind: "openapi",
          hint: "点「运行此步」读白盒；期望 before/after 长度与折角。失败：③ 未跑则 last 为空。",
          defaults: {},
          fields: [],
        },
      ],
    },
    {
      id: "ec616_r5_r9_compare",
      title: "EC616 R5/R9 一键对比",
      summary:
        "reload 双墙场景 → optimize-compare：同种子基线/仅R5/R5+R9，看路点·长度·折角差异（与 Planner 顶栏「路径对比」同源）。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          hint: "先 load-profile；期望 ok。失败：未连 Planner。",
          defaults: { id: "elite_ec616" },
          fields: [{ key: "id", label: "profile id", type: "string" }],
        },
        {
          id: "scene",
          title: "② 恢复双墙演示场景",
          op: "POST /api/scene/reload-builtin?persist=true",
          kind: "openapi",
          hint: "点「运行此步」恢复内置双墙；期望场景与 Planner 演示一致。失败：persist 未开则刷新丢失。",
          defaults: {},
          fields: [],
        },
        {
          id: "compare",
          title: "③ optimize-compare",
          op: "POST /api/plan/optimize-compare",
          hint: "seed=7；activate 可选 baseline|r5|r5_r9",
          kind: "openapi",
          defaults: {
            start: clone(EC616_R5_DEMO_START),
            goal: clone(EC616_R5_DEMO_GOAL),
            seed: 7,
            algorithm: "bi_rrt",
            max_iterations: 15000,
            timeout_s: 60,
            activate: "r5_r9",
          },
          fields: [
            { key: "start", label: "start", type: "json", syncJoints: true },
            { key: "goal", label: "goal", type: "json", syncJoints: true },
            { key: "seed", label: "seed", type: "number" },
            {
              key: "activate",
              label: "activate",
              type: "select",
              options: ["baseline", "r5", "r5_r9"],
            },
          ],
          after: function (ctx, data) {
            ctx.compare = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "summary",
          title: "④ 读取对比摘要",
          op: "GET /api/plan/last/optimize-compare",
          kind: "openapi",
          hint: "读上次 compare 摘要；期望见 baseline/r5/r5_r9 指标差。失败：③ 未成功则 404。",
          defaults: {},
          fields: [],
        },
      ],
    },
    {
      id: "ec616_r8_api",
      title: "EC616 R8 API 冒烟",
      summary:
        "无 ROS 也可：actions → status → recipes → joint_convert → path_fk → recipe smoke。验证 MoveIt 专用 REST 契约。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          hint: "载入 elite_ec616 供 joint_convert 用 start/goal。失败：跳过则⑤⑥ 用默认关节。",
          defaults: { id: "elite_ec616" },
          fields: [{ key: "id", label: "构型 id", type: "select", options: ["elite_ec616", "elite_cs66", "demo_6r"] }],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.start_q = profile.start_q;
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.goal_q = profile.goal_q;
          },
        },
        {
          id: "actions",
          title: "② R8 动作清单",
          op: "GET /api/r8/actions",
          kind: "openapi",
          hint: "只读列举 R8 action；期望 200 与列表。失败：服务端无 r8 模块。",
          defaults: {},
          fields: [],
        },
        {
          id: "status",
          title: "③ R8 状态",
          op: "GET /api/r8/status",
          hint: "查看 workspace_ok / move_group；无 ROS 也可",
          kind: "openapi",
          defaults: {},
          fields: [],
        },
        {
          id: "recipes",
          title: "④ R8 recipes 清单",
          op: "GET /api/r8/recipes",
          kind: "openapi",
          hint: "应含 smoke/headless_plan 等 id；无 ROS 也可 GET。失败：与 actions 同时 404→查 Planner。",
          defaults: {},
          fields: [],
        },
        {
          id: "joint_convert",
          title: "⑤ 关节 machine→URDF",
          op: "POST /api/model/joint_convert",
          hint: "与 R8 sync/pull_path 同一公式",
          kind: "openapi",
          defaults: function (ctx) {
            return {
              q: ctx.start_q || clone(EC616_START),
              direction: "machine_to_urdf",
            };
          },
          fields: [
            { key: "q", label: "q (rad×6)", type: "json" },
            {
              key: "direction",
              label: "direction",
              type: "select",
              options: ["machine_to_urdf", "urdf_to_machine"],
            },
          ],
        },
        {
          id: "path_fk",
          title: "⑥ 路径 FK（两路点）",
          op: "POST /api/model/path_fk",
          kind: "openapi",
          hint: "两点 FK 烟雾；期望 poses 数组。失败：path 非 rad×6 二维数组。",
          defaults: function (ctx) {
            return {
              path: [
                ctx.start_q || clone(EC616_START),
                ctx.goal_q || clone(EC616_GOAL),
              ],
            };
          },
          fields: [{ key: "path", label: "path (rad[][])", type: "json" }],
        },
        {
          id: "recipe_smoke",
          title: "⑦ recipes/smoke/run",
          op: "POST /api/r8/recipes/{recipe_id}/run",
          hint: "路径 recipe_id=smoke；无 ROS",
          kind: "openapi",
          pathParams: { recipe_id: "smoke" },
          defaults: { sync_scene: false, planning_time: 5 },
          fields: [
            { key: "planning_time", label: "planning_time", type: "number" },
            { key: "sync_scene", label: "sync_scene", type: "boolean" },
          ],
        },
      ],
    },
    {
      id: "ec616_r8_headless_plan",
      title: "EC616 MoveIt 无头规划组合",
      summary:
        "需 move_group：专用 REST sync → plan → pull-path（或一键 recipes/headless_plan）。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          hint: "真规划前必载 elite_ec616；期望 profile ok。失败：未载则 sync 用演示关节。",
          defaults: { id: "elite_ec616" },
          fields: [{ key: "id", label: "构型 id", type: "select", options: ["elite_ec616"] }],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.start_q = profile.start_q;
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.goal_q = profile.goal_q;
          },
        },
        {
          id: "status",
          title: "② R8 状态",
          op: "GET /api/r8/status",
          hint: "确认 move_group_services",
          kind: "openapi",
          defaults: {},
          fields: [],
        },
        {
          id: "sync",
          title: "③ POST /api/r8/sync",
          op: "POST /api/r8/sync",
          kind: "openapi",
          hint: "同步场景与起终点到 MoveIt；期望 ok。失败：无 ROS/move_group→本组合在此停。",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_R5_DEMO_START),
              goal: ctx.goal_q || clone(EC616_R5_DEMO_GOAL),
              sync_scene: true,
              planning_time: 10,
            };
          },
          fields: [
            { key: "start", label: "start", type: "json", syncJoints: true },
            { key: "goal", label: "goal", type: "json", syncJoints: true },
            { key: "sync_scene", label: "sync_scene", type: "boolean" },
          ],
        },
        {
          id: "plan",
          title: "④ POST /api/r8/plan",
          op: "POST /api/r8/plan",
          kind: "openapi",
          hint: "OMPL 规划；期望 success 与 path。失败：③ 未 sync 或 planning_time 过短。",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_R5_DEMO_START),
              goal: ctx.goal_q || clone(EC616_R5_DEMO_GOAL),
              sync_scene: true,
              planning_time: 10,
            };
          },
          fields: [
            { key: "start", label: "start", type: "json", syncJoints: true },
            { key: "goal", label: "goal", type: "json", syncJoints: true },
            { key: "planning_time", label: "planning_time", type: "number" },
          ],
        },
        {
          id: "pull",
          title: "⑤ POST /api/r8/pull-path",
          op: "POST /api/r8/pull-path",
          kind: "openapi",
          hint: "拉回关节 path 到 Planner；期望 waypoints。失败：④ 未规划成功。",
          defaults: {},
          fields: [],
        },
        {
          id: "recipe_one_shot",
          title: "⑥（可选）recipes/headless_plan 一键",
          op: "POST /api/r8/recipes/{recipe_id}/run",
          hint: "等价于 sync→plan→pull；可跳过上面分步",
          kind: "openapi",
          pathParams: { recipe_id: "headless_plan" },
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_R5_DEMO_START),
              goal: ctx.goal_q || clone(EC616_R5_DEMO_GOAL),
              sync_scene: true,
              planning_time: 10,
              stop_on_fail: true,
            };
          },
          fields: [
            { key: "start", label: "start", type: "json", syncJoints: true },
            { key: "goal", label: "goal", type: "json", syncJoints: true },
            { key: "stop_on_fail", label: "stop_on_fail", type: "boolean" },
          ],
        },
      ],
    },
    {
      id: "ec616_gplus_g1",
      title: "G1 交卷分析（Client 备料）",
      summary:
        "Client 准备材料：加载 → 规划 → 导出 → pull-run 采数 → POST G1/analyze。默认 dry_run 可演示；服务端不伪造 measured。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          hint: "点「运行此步」；期望 elite_ec616。失败：Planner 不可达。",
          defaults: { id: "elite_ec616" },
          fields: [
            { key: "id", label: "构型 id", type: "select", options: ["elite_ec616"] },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.start_q = profile.start_q;
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.goal_q = profile.goal_q;
          },
        },
        {
          id: "plan",
          title: "② 规划路径",
          op: "POST /api/plan/run",
          kind: "openapi",
          hint: "store 可开；期望成功 path 供 export。失败：起终点碰撞→换 seed。",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_R5_DEMO_START),
              goal: ctx.goal_q || clone(EC616_R5_DEMO_GOAL),
              params: { algorithm: "bi_rrt", seed: 7 },
              store: true,
            };
          },
          fields: [
            { key: "start", label: "start", type: "json", syncJoints: true },
            { key: "goal", label: "goal", type: "json", syncJoints: true },
            { key: "params", label: "params", type: "json" },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || {};
            ctx.plan_brief = {
              ok: p.ok,
              algorithm: (p.params && p.params.algorithm) || (p.result && p.result.algorithm),
              message: p.message || (p.result && p.result.message),
            };
          },
        },
        {
          id: "export",
          title: "③ 导出 EC 契约",
          op: "POST /api/execution/export",
          kind: "openapi",
          hint: "导出 commands+nominal；期望 n_commands>0。失败：② 未 store/规划失败。",
          defaults: { adapter_id: "ec616_tt", max_commands: 20000 },
          fields: [
            {
              key: "adapter_id",
              label: "adapter_id",
              type: "select",
              options: ["ec616_tt", "cs66_servoj", "cs66_trajectory"],
            },
            { key: "max_commands", label: "max_commands", type: "number" },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || {};
            ctx.commands = p.commands || [];
            ctx.nominal = p.nominal || [];
            ctx.export = p;
          },
        },
        {
          id: "pull",
          title: "④ Client 执行采数",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          hint: "真机：勾选「真机执行」+ 连接/Arm；取消 dry_run。analyze=false 把 measured 留给 G1",
          defaults: function (ctx, opts) {
            var body = {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: !opts.live,
              analyze: false,
              adapter_id: "ec616_tt",
              e_max_deg: 5,
              fault_debounce: 5,
              monitor_stale_s: 0.5,
              tt_overrun_s: 2.0,
              tt_lead_samples: 6,
              commands: ctx.commands || null,
            };
            if (opts.robot_ip) body.robot_ip = opts.robot_ip;
            return body;
          },
          fields: [
            {
              key: "dry_run",
              label: "dry_run（勾选=仿真不写真机）",
              type: "boolean",
              hint: "真机请取消勾选，或勾选顶栏「真机执行」",
            },
            { key: "analyze", label: "analyze（建议 false，交卷给 G1）", type: "boolean" },
            { key: "adapter_id", label: "adapter_id", type: "string" },
            { key: "robot_ip", label: "robot_ip（可空=用侧栏已连接 IP）", type: "string" },
            { key: "e_max_deg", label: "e_max_deg", type: "number" },
            {
              key: "tt_overrun_s",
              label: "tt_overrun_s（落后容差秒）",
              type: "number",
              hint: "墙钟落后规划超过该值 → TT_OVERRUN；真机建议 1–3",
            },
            {
              key: "tt_lead_samples",
              label: "tt_lead_samples（缓冲超前点数）",
              type: "number",
            },
            { key: "commands", label: "commands", type: "json" },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || {};
            var ex = p.execution || p;
            ctx.measured = ex.measured || (p.execution && p.execution.measured) || [];
            ctx.stop_reason = ex.stop_reason || p.stop_reason;
            ctx.pull = p;
            var cfg = (ex && ex.config) || (p.execution && p.execution.config) || {};
            if (cfg.e_max_deg != null) ctx.pull_e_max_deg = cfg.e_max_deg;
            if (cfg.fault_debounce != null)
              ctx.pull_fault_debounce = cfg.fault_debounce;
          },
        },
        {
          id: "g1_analyze",
          title: "⑤ G1 交卷分析",
          op: "POST /api/gplus/modules/{module_id}/analyze",
          kind: "openapi",
          pathParams: { module_id: "G1" },
          hint: "把 Client 采到的 measured + nominal 交给服务端分析",
          defaults: function (ctx) {
            return {
              materials: {
                adapter_id: "ec616_tt",
                measured: ctx.measured || [],
                nominal: ctx.nominal || [],
                commands: ctx.commands || [],
                plan: ctx.plan_brief || null,
                stop_reason: ctx.stop_reason || null,
                // Match live pull gate; 3° rejects most real EC616 streams.
                e_max_deg:
                  ctx.pull_e_max_deg != null ? ctx.pull_e_max_deg : 8,
                fault_debounce:
                  ctx.pull_fault_debounce != null
                    ? ctx.pull_fault_debounce
                    : 8,
                lag_max_s: 0.35,
              },
            };
          },
          fields: [{ key: "materials", label: "materials", type: "json" }],
        },
      ],
    },
    {
      id: "ec616_gplus_g2",
      title: "G2 安全注入交卷",
      paramsVersion: "2026-12-02-g2failpass",
      summary:
        "仿 G1 交卷链：加载 → 规划 → 导出 → Client 按剧本注入采证 → POST G2/analyze。所有剧本均为失败即通过（打出期望停因）。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          hint: "G2 链起点；期望 profile ok。失败：Base URL 错误。",
          defaults: { id: "elite_ec616" },
          fields: [
            { key: "id", label: "构型 id", type: "select", options: ["elite_ec616"] },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.start_q = profile.start_q;
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.goal_q = profile.goal_q;
          },
        },
        {
          id: "catalog",
          title: "② 拉取 G2 剧本",
          kind: "local",
          localMethod: "GET",
          localPath: "/api/ec616/g2/catalog",
          hint: "Client 剧本目录；与 Planner G2 catalog 对齐",
          defaults: {},
          fields: [],
          after: function (ctx, data) {
            ctx.g2_catalog = data;
            ctx.g2_demo_ids = data.demo_ids || [];
          },
        },
        {
          id: "plan",
          title: "③ 规划短路径",
          op: "POST /api/plan/run",
          kind: "openapi",
          hint: "短段+store；期望 commands 原料。失败：与 G1 相同规划错误。",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_R5_DEMO_START),
              goal: ctx.goal_q || clone(EC616_R5_DEMO_GOAL),
              params: { algorithm: "bi_rrt", seed: 7 },
              store: true,
            };
          },
          fields: [
            { key: "start", label: "start", type: "json", syncJoints: true },
            { key: "goal", label: "goal", type: "json", syncJoints: true },
            { key: "params", label: "params", type: "json" },
          ],
        },
        {
          id: "export",
          title: "④ 导出 EC 契约",
          op: "POST /api/execution/export",
          kind: "openapi",
          hint: "供⑤ 注入用 commands；期望非空。失败：③ 无轨迹。",
          defaults: { adapter_id: "ec616_tt", max_commands: 20000 },
          fields: [
            {
              key: "adapter_id",
              label: "adapter_id",
              type: "select",
              options: ["ec616_tt", "cs66_servoj", "cs66_trajectory"],
            },
            { key: "max_commands", label: "max_commands", type: "number" },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || {};
            ctx.commands = p.commands || [];
            ctx.nominal = p.nominal || [];
            ctx.export = p;
          },
        },
        {
          id: "g2_inject",
          title: "⑤ Client 注入采证",
          kind: "local",
          localPath: "/api/ec616/g2/run-scenario",
          hint:
            "全部剧本：执行侧失败并打出期望停因才算通过（失败即成功）。commands 默认用④导出；看门狗/重连可不依赖命令流。",
          defaults: function (ctx, opts) {
            var body = {
              scenario_id: "tracking_overdev",
              dry_run: !opts.live,
              commands: ctx.commands || [],
            };
            if (opts.robot_ip) body.robot_ip = opts.robot_ip;
            return body;
          },
          paramActions: [
            {
              id: "sc_tracking",
              label: "跟踪超差",
              apply: function (params) {
                params.scenario_id = "tracking_overdev";
              },
            },
            {
              id: "sc_max_delta",
              label: "MAX_DELTA",
              apply: function (params) {
                params.scenario_id = "max_delta_trip";
              },
            },
            {
              id: "sc_soft",
              label: "软限位",
              apply: function (params) {
                params.scenario_id = "soft_limit_trip";
              },
            },
            {
              id: "sc_estop",
              label: "软急停",
              apply: function (params) {
                params.scenario_id = "soft_estop";
              },
            },
            {
              id: "sc_enable",
              label: "未使能",
              apply: function (params) {
                params.scenario_id = "enable_denied";
              },
            },
            {
              id: "sc_watchdog",
              label: "看门狗",
              apply: function (params) {
                params.scenario_id = "watchdog_timeout";
              },
            },
            {
              id: "sc_reconnect",
              label: "重连超时",
              apply: function (params) {
                params.scenario_id = "reconnect_timeout";
              },
            },
          ],
          fields: [
            {
              key: "scenario_id",
              label: "注入剧本",
              type: "select",
              options: [
                "tracking_overdev",
                "max_delta_trip",
                "soft_limit_trip",
                "soft_estop",
                "enable_denied",
                "watchdog_timeout",
                "reconnect_timeout",
              ],
              hint:
                "期望停因：TRACKING_LAG / MAX_DELTA / SOFT_LIMIT / ESTOP / NOT_ARMED / FB_LOST / SESSION_ABORT",
              presets: [
                { label: "跟踪超差", value: "tracking_overdev" },
                { label: "软限位", value: "soft_limit_trip" },
                { label: "未使能", value: "enable_denied" },
                { label: "看门狗", value: "watchdog_timeout" },
                { label: "重连超时", value: "reconnect_timeout" },
              ],
            },
            {
              key: "dry_run",
              label: "软件注入 dry_run",
              type: "boolean",
              hint: "勾选=不连真机；真机请取消，或勾选顶栏「真机执行」",
            },
            {
              key: "robot_ip",
              label: "控箱 IP",
              type: "string",
              placeholder: "可空=用侧栏已连接会话",
              hint: "仅真机需要；已连接时可留空",
            },
            {
              key: "commands",
              label: "EC 命令流（自动带入④）",
              type: "json",
              hint: "一般不用手改；重新导出后会自动刷新",
            },
          ],
          after: function (ctx, data) {
            ctx.g2_run = data;
            ctx.g2_materials = (data && data.materials) || null;
            ctx.stop_reason =
              (data && data.execution && data.execution.stop_reason) ||
              (data && data.materials && data.materials.stop_reason) ||
              null;
          },
        },
        {
          id: "g2_analyze",
          title: "⑥ G2 交卷分析",
          op: "POST /api/gplus/modules/{module_id}/analyze",
          kind: "openapi",
          pathParams: { module_id: "G2" },
          hint: "字段由⑤自动填好；确认后交卷，服务端对照剧本 expect",
          defaults: function (ctx) {
            var m = ctx.g2_materials || {
              scenario_id: "tracking_overdev",
              observed_states: [],
              log_events: [],
              dry_run: true,
              stop_reason: null,
            };
            return { materials: clone(m) };
          },
          fields: [
            {
              key: "materials.scenario_id",
              label: "剧本 id",
              type: "select",
              options: [
                "tracking_overdev",
                "max_delta_trip",
                "soft_limit_trip",
                "soft_estop",
                "enable_denied",
                "watchdog_timeout",
                "reconnect_timeout",
              ],
              hint: "须与⑤注入的剧本一致",
            },
            {
              key: "materials.observed_states",
              label: "观测状态序列",
              type: "json",
              hint: "如 [IDLE, OPEN, ARMED, STREAMING, TRACKING_LAG, FAULT]",
            },
            {
              key: "materials.log_events",
              label: "日志事件",
              type: "json",
              hint: "匹配 expect 里 log:xxx，如 [\"overdev\"]",
            },
            {
              key: "materials.stop_reason",
              label: "stop_reason",
              type: "string",
              hint: "⑤ 的执行停因，辅助对照",
            },
            {
              key: "materials.dry_run",
              label: "dry_run（交卷标记）",
              type: "boolean",
            },
          ],
        },
      ],
    },
    {
      id: "ec616_gplus_g3",
      title: "G3 可执行性门禁",
      paramsVersion: "2026-12-02-g3",
      summary:
        "服务端门禁：规划短段 → G3 PASS（软限幅）→ G3 REJECT（收紧，失败即通过）→ 恢复后 require_executable 导出。差在「默认强制 + 失败分类」。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          defaults: { id: "elite_ec616" },
          fields: [
            {
              key: "id",
              label: "构型",
              type: "select",
              options: ["elite_ec616", "elite_cs66", "demo_6r"],
              hint: "G3 请保持 elite_ec616",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            ctx.start_q = clone(EC616_R3_START);
            ctx.goal_q = clone(EC616_R3_GOAL);
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.profile_start_q = profile.start_q;
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.profile_goal_q = profile.goal_q;
          },
        },
        {
          id: "plan",
          title: "② 规划短路径",
          op: "POST /api/plan/run",
          kind: "openapi",
          hint: "起终点按度编辑；须 store=true 以便服务端生成赋时轨迹供 G3 检查",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_R3_START),
              goal: ctx.goal_q || clone(EC616_R3_GOAL),
              store: true,
              params: {
                algorithm: "bi_rrt",
                seed: 7,
                max_iterations: 8000,
                timeout_s: 60,
                extra: { path_optimize: true },
              },
            };
          },
          paramActions: [
            {
              id: "preset_segment",
              label: "恢复预置短段",
              apply: function (params) {
                params.start = clone(EC616_R3_START);
                params.goal = clone(EC616_R3_GOAL);
                params.store = true;
              },
            },
          ],
          fields: [
            {
              key: "start",
              label: "起点 (°×6)",
              type: "joints_deg",
              syncJoints: true,
              presets: [{ label: "预置起点", value: clone(EC616_R3_START) }],
            },
            {
              key: "goal",
              label: "终点 (°×6)",
              type: "joints_deg",
              syncJoints: true,
              presets: [{ label: "预置终点", value: clone(EC616_R3_GOAL) }],
            },
            {
              key: "params.algorithm",
              label: "规划算法",
              type: "select",
              options: ["bi_rrt", "rrt", "rrt_star", "apf_rrt"],
            },
            {
              key: "store",
              label: "写入 last 轨迹",
              type: "boolean",
              hint: "必须开，G3 读服务端 last_trajectory",
            },
          ],
        },
        {
          id: "g3_pass",
          title: "③ G3 门禁（应 PASS）",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G3" },
          expectBodyOk: true,
          hint: "软限幅 + require_executable；期望 gate=PASS",
          defaults: {
            params: {
              require_executable: true,
              include_tt: true,
              adapter_id: "ec616_tt",
              v_lim: EC616_R3_V,
              a_lim: EC616_R3_A,
              j_lim: EC616_R3_J,
              strict_jerk: false,
              tol_frac: 0.02,
              tt_t: 0.008,
              max_delta_deg: 2.0,
              stream_max_rad_s: 0.5,
            },
          },
          paramActions: [
            {
              id: "soft_limits",
              label: "实验室软限幅 0.4/0.5/5",
              apply: function (params) {
                if (!params.params) params.params = {};
                params.params.v_lim = EC616_R3_V;
                params.params.a_lim = EC616_R3_A;
                params.params.j_lim = EC616_R3_J;
                params.params.strict_jerk = false;
                params.params.require_executable = true;
                params.params.include_tt = true;
              },
            },
          ],
          fields: [
            {
              key: "params.require_executable",
              label: "强制可执行门禁",
              type: "boolean",
              hint: "开=未通过则 REJECT",
            },
            {
              key: "params.include_tt",
              label: "含 EC616 TT 检查",
              type: "boolean",
            },
            {
              key: "params.adapter_id",
              label: "适配器",
              type: "select",
              options: ["ec616_tt", "cs66_servoj", "cs66_trajectory"],
            },
            {
              key: "params.v_lim",
              label: "速度上限 v (rad/s)",
              type: "number",
              step: 0.05,
              min: 0.01,
              presets: [
                { label: "0.4", value: 0.4 },
                { label: "1.0", value: 1.0 },
              ],
            },
            {
              key: "params.a_lim",
              label: "加速度上限 a (rad/s²)",
              type: "number",
              step: 0.05,
              min: 0.01,
              presets: [
                { label: "0.5", value: 0.5 },
                { label: "2.0", value: 2.0 },
              ],
            },
            {
              key: "params.j_lim",
              label: "加加速度 j (rad/s³)",
              type: "number",
              step: 0.5,
              presets: [
                { label: "5", value: 5 },
                { label: "15", value: 15 },
              ],
            },
            {
              key: "params.strict_jerk",
              label: "jerk 超限算失败",
              type: "boolean",
              hint: "关=仅警告（实验室默认）",
            },
            {
              key: "params.tt_t",
              label: "TT 周期 (s)",
              type: "number",
              step: 0.001,
              presets: [
                { label: "8ms", value: 0.008 },
                { label: "16ms", value: 0.016 },
              ],
            },
            {
              key: "params.max_delta_deg",
              label: "单步最大 |Δq| (°)",
              type: "number",
              step: 0.1,
              presets: [
                { label: "2°", value: 2 },
                { label: "3°", value: 3 },
              ],
            },
          ],
          after: function (ctx, data) {
            ctx.g3_pass = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "g3_reject",
          title: "④ G3 门禁（应 REJECT）",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G3" },
          expectBodyOk: false,
          hint: "故意把 v/a 收到几乎为 0；本步「门禁拒绝」才算通过（失败即成功）",
          defaults: {
            params: {
              require_executable: true,
              include_tt: true,
              adapter_id: "ec616_tt",
              v_lim: 0.000001,
              a_lim: 0.000001,
              tol_frac: 0,
              tt_t: 0.008,
              max_delta_deg: 2.0,
              stream_max_rad_s: 0.5,
            },
          },
          paramActions: [
            {
              id: "tighten",
              label: "收紧到几乎 0",
              apply: function (params) {
                if (!params.params) params.params = {};
                params.params.v_lim = 0.000001;
                params.params.a_lim = 0.000001;
                params.params.tol_frac = 0;
                params.params.require_executable = true;
              },
            },
          ],
          fields: [
            {
              key: "params.require_executable",
              label: "强制可执行门禁",
              type: "boolean",
              hint: "须开，才会 REJECT 而非 WARN",
            },
            {
              key: "params.v_lim",
              label: "速度上限 v (rad/s)",
              type: "number",
              step: 0.000001,
              hint: "保持极小以触发限幅",
            },
            {
              key: "params.a_lim",
              label: "加速度上限 a (rad/s²)",
              type: "number",
              step: 0.000001,
            },
            {
              key: "params.tol_frac",
              label: "相对容差",
              type: "number",
              step: 0.01,
              hint: "自检建议 0",
            },
            {
              key: "params.include_tt",
              label: "含 EC616 TT 检查",
              type: "boolean",
            },
          ],
          after: function (ctx, data) {
            ctx.g3_reject = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "g3_pass_again",
          title: "⑤ 恢复软限后再 PASS",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G3" },
          expectBodyOk: true,
          hint: "恢复实验室软限幅，确认门禁重新放行",
          defaults: {
            params: {
              require_executable: true,
              include_tt: true,
              adapter_id: "ec616_tt",
              v_lim: EC616_R3_V,
              a_lim: EC616_R3_A,
              j_lim: EC616_R3_J,
              strict_jerk: false,
              tol_frac: 0.02,
              tt_t: 0.008,
              max_delta_deg: 2.0,
              stream_max_rad_s: 0.5,
            },
          },
          fields: [
            {
              key: "params.v_lim",
              label: "速度上限 v (rad/s)",
              type: "number",
              step: 0.05,
              presets: [{ label: "0.4", value: 0.4 }],
            },
            {
              key: "params.a_lim",
              label: "加速度上限 a (rad/s²)",
              type: "number",
              step: 0.05,
              presets: [{ label: "0.5", value: 0.5 }],
            },
            {
              key: "params.strict_jerk",
              label: "jerk 超限算失败",
              type: "boolean",
              hint: "关=仅警告",
            },
            {
              key: "params.require_executable",
              label: "强制可执行门禁",
              type: "boolean",
            },
          ],
          after: function (ctx, data) {
            ctx.g3_pass_again =
              window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "export_gate",
          title: "⑥ 可执行才导出",
          op: "POST /api/execution/export",
          kind: "openapi",
          expectBodyOk: true,
          hint: "require_executable=true：门禁未通过则拒绝吐 commands",
          defaults: {
            adapter_id: "ec616_tt",
            max_commands: 20000,
            require_executable: true,
            tt_t: 0.008,
            max_delta_deg: 2.0,
            stream_max_rad_s: 0.5,
          },
          fields: [
            {
              key: "adapter_id",
              label: "适配器",
              type: "select",
              options: ["ec616_tt", "cs66_servoj", "cs66_trajectory"],
            },
            {
              key: "require_executable",
              label: "导出前强制可执行",
              type: "boolean",
              hint: "G3 落地关键：默认开",
            },
            {
              key: "max_commands",
              label: "max_commands",
              type: "number",
            },
            {
              key: "max_delta_deg",
              label: "单步最大 |Δq| (°)",
              type: "number",
              step: 0.1,
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || {};
            ctx.commands = p.commands || [];
            ctx.export = p;
          },
        },
      ],
    },
    {
      id: "ec616_gplus_g4",
      title: "G4 Catalog 跑分",
      paramsVersion: "2026-12-02-g4sync",
      summary:
        "服务端批跑：载入构型 → G4 对 catalog default pose 跑分（成功率/耗时/路径指标+失败分类）→ 门槛收紧（失败即通过）→ 恢复建议门槛。差在批量跑分与门槛，不堆场景。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          defaults: { id: "elite_ec616" },
          fields: [
            {
              key: "id",
              label: "构型",
              type: "select",
              options: ["elite_ec616", "elite_cs66", "demo_6r"],
              hint: "G4 请保持 elite_ec616（有完整 scenes/catalog）",
            },
          ],
        },
        {
          id: "g4_bench",
          title: "② G4 跑分（应 PASS）",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G4" },
          expectBodyOk: true,
          hint: "默认抽跑 empty+dual_wall；场景多选不选=全 catalog。成功后可选 G3 可执行检查。",
          defaults: {
            params: {
              profile_id: "elite_ec616",
              scene_ids: ["empty", "dual_wall"],
              n_repeats: 1,
              timeout_s: 60,
              check_executable: true,
              success_rate_min: 0.9,
              p95_plan_time_s: 30,
            },
          },
          paramActions: [
            {
              id: "subset_fast",
              label: "快速子集 empty+dual_wall",
              apply: function (params) {
                if (!params.params) params.params = {};
                params.params.scene_ids = ["empty", "dual_wall"];
                params.params.success_rate_min = 0.9;
                params.params.p95_plan_time_s = 30;
              },
            },
            {
              id: "full_catalog",
              label: "全 catalog（较慢）",
              apply: function (params) {
                if (!params.params) params.params = {};
                params.params.scene_ids = [];
              },
            },
          ],
          fields: [
            {
              key: "params.scene_ids",
              label: "场景（多选）",
              type: "multiselect",
              options: EC616_G4_SCENES,
              size: 6,
              hint: "Ctrl/⌘ 多选；不选=全 catalog",
            },
            {
              key: "params.n_repeats",
              label: "每场景重复次数",
              type: "number",
              step: 1,
              min: 1,
              presets: [
                { label: "1", value: 1 },
                { label: "3", value: 3 },
              ],
            },
            {
              key: "params.timeout_s",
              label: "单次规划超时 (s)",
              type: "number",
              step: 5,
              presets: [
                { label: "30", value: 30 },
                { label: "60", value: 60 },
              ],
            },
            {
              key: "params.check_executable",
              label: "规划成功后跑 G3",
              type: "boolean",
              hint: "开=REJECT 记为 not_executable",
            },
            {
              key: "params.success_rate_min",
              label: "成功率门槛",
              type: "number",
              step: 0.05,
              min: 0,
              max: 1.01,
              presets: [
                { label: "0.9", value: 0.9 },
                { label: "1.0", value: 1.0 },
              ],
            },
            {
              key: "params.p95_plan_time_s",
              label: "p95 耗时门槛 (s)",
              type: "number",
              step: 1,
              presets: [
                { label: "30", value: 30 },
                { label: "60", value: 60 },
              ],
            },
          ],
          after: function (ctx, data) {
            ctx.g4_bench = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "g4_reject",
          title: "③ 门槛收紧（应 FAIL）",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G4" },
          expectBodyOk: false,
          hint: "故意把 success_rate_min 设为 1.01；本步「门槛 FAIL」才算通过（失败即成功）。场景/重复次数默认继承②。",
          defaults: function (ctx) {
            return {
              params: {
                profile_id: ctx.g4_profile_id || "elite_ec616",
                scene_ids:
                  ctx.g4_scene_ids != null
                    ? clone(ctx.g4_scene_ids)
                    : ["empty", "dual_wall"],
                n_repeats:
                  ctx.g4_n_repeats != null ? Number(ctx.g4_n_repeats) : 1,
                timeout_s:
                  ctx.g4_timeout_s != null ? Number(ctx.g4_timeout_s) : 60,
                check_executable:
                  ctx.g4_check_executable != null
                    ? !!ctx.g4_check_executable
                    : true,
                success_rate_min: 1.01,
                p95_plan_time_s: 30,
              },
            };
          },
          paramActions: [
            {
              id: "impossible_rate",
              label: "成功率门槛 1.01",
              apply: function (params) {
                if (!params.params) params.params = {};
                params.params.success_rate_min = 1.01;
              },
            },
          ],
          fields: [
            {
              key: "params.scene_ids",
              label: "场景（多选）",
              type: "multiselect",
              options: EC616_G4_SCENES,
              size: 6,
              hint: "与上一步一致即可，避免重跑全量；不选=全量",
            },
            {
              key: "params.success_rate_min",
              label: "成功率门槛",
              type: "number",
              step: 0.01,
              hint: "保持 >1 以强制 FAIL",
            },
            {
              key: "params.check_executable",
              label: "规划成功后跑 G3",
              type: "boolean",
            },
            {
              key: "params.n_repeats",
              label: "每场景重复次数",
              type: "number",
              step: 1,
              min: 1,
            },
          ],
          after: function (ctx, data) {
            ctx.g4_reject = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "g4_pass_again",
          title: "④ 恢复建议门槛再 PASS",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G4" },
          expectBodyOk: true,
          hint: "恢复 success_rate_min=0.9 / p95=30，确认门槛重新放行。场景/重复次数默认继承②。",
          defaults: function (ctx) {
            return {
              params: {
                profile_id: ctx.g4_profile_id || "elite_ec616",
                scene_ids:
                  ctx.g4_scene_ids != null
                    ? clone(ctx.g4_scene_ids)
                    : ["empty", "dual_wall"],
                n_repeats:
                  ctx.g4_n_repeats != null ? Number(ctx.g4_n_repeats) : 1,
                timeout_s:
                  ctx.g4_timeout_s != null ? Number(ctx.g4_timeout_s) : 60,
                check_executable:
                  ctx.g4_check_executable != null
                    ? !!ctx.g4_check_executable
                    : true,
                success_rate_min: 0.9,
                p95_plan_time_s: 30,
              },
            };
          },
          fields: [
            {
              key: "params.scene_ids",
              label: "场景（多选）",
              type: "multiselect",
              options: EC616_G4_SCENES,
              size: 6,
              hint: "默认继承②；不选=全 catalog",
            },
            {
              key: "params.n_repeats",
              label: "每场景重复次数",
              type: "number",
              step: 1,
              min: 1,
              hint: "默认继承②",
              presets: [
                { label: "1", value: 1 },
                { label: "3", value: 3 },
                { label: "5", value: 5 },
              ],
            },
            {
              key: "params.success_rate_min",
              label: "成功率门槛",
              type: "number",
              step: 0.05,
              presets: [{ label: "0.9", value: 0.9 }],
            },
            {
              key: "params.p95_plan_time_s",
              label: "p95 耗时门槛 (s)",
              type: "number",
              step: 1,
              presets: [{ label: "30", value: 30 }],
            },
            {
              key: "params.check_executable",
              label: "规划成功后跑 G3",
              type: "boolean",
            },
          ],
          after: function (ctx, data) {
            ctx.g4_pass_again =
              window.ArmClientRecipes.responseJson(data) || data;
          },
        },
      ],
    },
    {
      id: "ec616_gplus_g5",
      title: "G5 标定残差交卷",
      paramsVersion: "2026-12-02-g5form",
      summary:
        "先选路径：fk_self=无真机验链路；manual=示教法兰/TCP。材料含 tcp、measured_flange、measured_tcp；服务端对比 FK 法兰与法兰×TCP。仅 fk_self 跑超差 FAIL 演示。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          defaults: { id: "elite_ec616" },
          fields: [
            {
              key: "id",
              label: "构型",
              type: "select",
              options: ["elite_ec616", "elite_cs66", "demo_6r"],
              hint: "G5 请保持 elite_ec616",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            var loaded = (p && p.loaded) || {};
            var robot = loaded.robot || {};
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.start_q = profile.start_q;
            else if (Array.isArray(robot.start_q) && robot.start_q.length)
              ctx.start_q = robot.start_q;
            else ctx.start_q = clone(EC616_START);
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.goal_q = profile.goal_q;
            else if (Array.isArray(robot.goal_q) && robot.goal_q.length)
              ctx.goal_q = robot.goal_q;
            else ctx.goal_q = clone(EC616_GOAL);
          },
        },
        {
          id: "g5_prepare_ok",
          title: "② 选路径并备料",
          kind: "local",
          localPath: "/api/ec616/g5/prepare-materials",
          hint:
            "fk_self：模型法兰/TCP 自比。manual：填 tcp + measured_flange / measured_tcp（无工具可只填法兰）。",
          defaults: function (ctx, opts) {
            return {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s || 60,
              mode: "fk_self",
              tcp: null,
              qs: [
                {
                  id: "start",
                  label: "构型 start_q",
                  q: ctx.start_q || clone(EC616_START),
                },
                {
                  id: "goal",
                  label: "构型 goal_q",
                  q: ctx.goal_q || clone(EC616_GOAL),
                },
              ],
              points: [
                {
                  id: "teach1",
                  label: "示教点1",
                  q: ctx.start_q || clone(EC616_START),
                  measured_flange: { xyz: [0, 0, 0] },
                  measured_tcp: { xyz: [0, 0, 0] },
                },
              ],
              pos_err_m_max: 0.005,
              rot_err_rad_max: 0.02,
              include_snapshot: true,
              label: "fk_self",
            };
          },
          paramActions: [
            {
              id: "path_pipeline",
              label: "路径：链路 fk_self",
              apply: function (params, ctx) {
                params.mode = "fk_self";
                params.label = "fk_self";
                params.qs = [
                  {
                    id: "start",
                    label: "构型 start_q",
                    q: (ctx && ctx.start_q) || clone(EC616_START),
                  },
                  {
                    id: "goal",
                    label: "构型 goal_q",
                    q: (ctx && ctx.goal_q) || clone(EC616_GOAL),
                  },
                ];
              },
            },
            {
              id: "path_manual",
              label: "路径：真机 manual",
              apply: function (params, ctx) {
                params.mode = "manual";
                params.label = "manual";
                params.tcp = {
                  enabled: true,
                  pose: { xyz: [0, 0, 0.09], rpy: [0, 0, 0] },
                };
                params.points = [
                  {
                    id: "teach1",
                    label: "示教点1",
                    q: (ctx && ctx.start_q) || clone(EC616_START),
                    measured_flange: { xyz: [0, 0, 0] },
                    measured_tcp: { xyz: [0, 0, 0] },
                  },
                  {
                    id: "teach2",
                    label: "示教点2",
                    q: (ctx && ctx.goal_q) || clone(EC616_GOAL),
                    measured_flange: { xyz: [0, 0, 0] },
                    measured_tcp: { xyz: [0, 0, 0] },
                  },
                ];
              },
            },
            {
              id: "tcp_off",
              label: "无工具（仅法兰）",
              apply: function (params) {
                params.tcp = {
                  enabled: false,
                  pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] },
                };
                if (Array.isArray(params.points)) {
                  params.points = params.points.map(function (p) {
                    var n = clone(p);
                    delete n.measured_tcp;
                    if (!n.measured_flange && n.measured_xyz) {
                      n.measured_flange = { xyz: n.measured_xyz };
                    }
                    return n;
                  });
                }
              },
            },
          ],
          fields: [
            {
              key: "mode",
              label: "验收路径",
              type: "select",
              options: ["fk_self", "manual"],
              hintByValue: {
                fk_self: "无真机：模型法兰/TCP 自比验链路",
                manual: "真机：填 tcp + 法兰/TCP 实测",
              },
            },
            {
              key: "tcp",
              label: "TCP（法兰系）",
              type: "tcp",
              hint: "默认用构型 tool；自定义可填相对法兰 xyz/rpy。无工具点下方「无工具」。",
            },
            {
              key: "qs",
              label: "采样关节 qs",
              type: "json",
              visibleWhen: { key: "mode", equals: "fk_self" },
              hint: "[{id, q}]；生成 measured_flange / measured_tcp",
            },
            {
              key: "points",
              label: "示教点",
              type: "g5_points",
              visibleWhen: { key: "mode", equals: "manual" },
              hint:
                "每点填关节 q（可同步真机）+ 法兰实测；有工具再填 TCP 实测。姿态勾选「含 rpy」。",
            },
            {
              key: "pos_err_m_max",
              label: "位置门槛 (m)",
              type: "number",
              step: 0.001,
              presets: [
                { label: "5mm", value: 0.005 },
                { label: "2mm", value: 0.002 },
              ],
            },
            {
              key: "rot_err_rad_max",
              label: "姿态门槛 (rad)",
              type: "number",
              step: 0.005,
              visibleWhen: { key: "mode", equals: "manual" },
              hint: "填了 rpy 才卡姿态",
              presets: [
                { label: "0.02", value: 0.02 },
                { label: "0.05", value: 0.05 },
              ],
            },
            {
              key: "include_snapshot",
              label: "附带 R6 快照",
              type: "boolean",
            },
          ],
          after: function (ctx, data) {
            ctx.g5_prepare_ok = data;
            ctx.g5_mode = (data && data.mode) || "fk_self";
            ctx.g5_materials = (data && data.materials) || null;
            ctx.g5_points =
              (data && data.materials && data.materials.points) || null;
          },
        },
        {
          id: "g5_analyze_pass",
          title: "③ 交卷分析",
          op: "POST /api/gplus/modules/{module_id}/analyze",
          kind: "openapi",
          pathParams: { module_id: "G5" },
          expectBodyOk: true,
          hint:
            "提交②的 materials。fk_self 应 PASS；manual 为真实残差——超差则本步失败（说明要标定，不是演示）。",
          defaults: function (ctx) {
            return {
              materials: ctx.g5_materials || {
                points: [],
                pos_err_m_max: 0.005,
                include_snapshot: true,
              },
            };
          },
          fields: [
            {
              key: "materials.tcp",
              label: "tcp",
              type: "json",
            },
            {
              key: "materials.points",
              label: "points（flange/tcp）",
              type: "json",
            },
            {
              key: "materials.pos_err_m_max",
              label: "位置门槛 (m)",
              type: "number",
              step: 0.001,
            },
            {
              key: "materials.include_snapshot",
              label: "附带 R6 快照",
              type: "boolean",
            },
          ],
          after: function (ctx, data) {
            ctx.g5_pass = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "g5_prepare_fail",
          title: "④ 链路演示：故意超差备料",
          kind: "local",
          localPath: "/api/ec616/g5/prepare-materials",
          hint: "仅 fk_self 路径；真机 manual 一键会跳过。",
          skipWhen: function (ctx) {
            return String(ctx.g5_mode || "") === "manual";
          },
          defaults: function (ctx, opts) {
            return {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s || 60,
              mode: "fk_offset",
              offset_xyz: [0.02, 0, 0],
              qs: [
                {
                  id: "start",
                  label: "构型 start_q",
                  q: ctx.start_q || clone(EC616_START),
                },
                {
                  id: "goal",
                  label: "构型 goal_q",
                  q: ctx.goal_q || clone(EC616_GOAL),
                },
              ],
              pos_err_m_max: 0.005,
              include_snapshot: true,
              label: "fk_offset",
              compare_before: ctx.g5_points || null,
            };
          },
          fields: [
            {
              key: "offset_xyz",
              label: "偏移 xyz (m)",
              type: "json",
              hint: "默认 +20mm X，只为演示门槛 FAIL",
            },
            {
              key: "qs",
              label: "采样关节 qs",
              type: "json",
            },
          ],
          after: function (ctx, data) {
            ctx.g5_prepare_fail = data;
            ctx.g5_materials_fail = (data && data.materials) || null;
          },
        },
        {
          id: "g5_analyze_fail",
          title: "⑤ 链路演示：交卷应 FAIL",
          op: "POST /api/gplus/modules/{module_id}/analyze",
          kind: "openapi",
          pathParams: { module_id: "G5" },
          expectBodyOk: false,
          hint: "仅 fk_self 路径；门禁 FAIL 即本步通过。真机 manual 跳过。",
          skipWhen: function (ctx) {
            return String(ctx.g5_mode || "") === "manual";
          },
          defaults: function (ctx) {
            return {
              materials: ctx.g5_materials_fail || {
                points: [],
                pos_err_m_max: 0.005,
                label: "fk_offset",
              },
            };
          },
          fields: [
            {
              key: "materials.points",
              label: "points",
              type: "json",
            },
            {
              key: "materials.compare_before",
              label: "compare_before",
              type: "json",
              hint: "与②对比，看 delta_mm",
            },
          ],
          after: function (ctx, data) {
            ctx.g5_fail = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
      ],
    },
    {
      id: "ec616_gplus_g6",
      title: "G6 规划诊断与换种子",
      paramsVersion: "2026-12-02-g6",
      summary:
        "服务端诊断：双墙场景故意饿死规划 → G6 出原因码+冻结包 → 换种子重试放宽参数 → RETRY_PASS。差在可运营失败与参数冻结。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          defaults: { id: "elite_ec616" },
          fields: [
            {
              key: "id",
              label: "构型",
              type: "select",
              options: ["elite_ec616", "elite_cs66", "demo_6r"],
              hint: "G6 请保持 elite_ec616",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            ctx.start_q = clone(EC616_R5_DEMO_START);
            ctx.goal_q = clone(EC616_R5_DEMO_GOAL);
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.profile_start_q = profile.start_q;
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.profile_goal_q = profile.goal_q;
          },
        },
        {
          id: "scene",
          title: "② 应用双墙场景",
          op: "POST /api/scene/catalog/apply",
          kind: "openapi",
          hint: "挡住直线，迫使 RRT；后续饿死迭代才会稳定失败",
          defaults: {
            scene_id: "dual_wall",
            persist: true,
            apply_default_pose: false,
          },
          fields: [
            {
              key: "scene_id",
              label: "场景",
              type: "select",
              options: EC616_G4_SCENES,
            },
            {
              key: "persist",
              label: "持久化 scene",
              type: "boolean",
            },
          ],
        },
        {
          id: "plan_fail",
          title: "③ 故意失败规划",
          op: "POST /api/plan/run",
          kind: "openapi",
          expectBodyOk: false,
          hint: "极紧 timeout/iterations；期望 success=false（失败即通过）",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_R5_DEMO_START),
              goal: ctx.goal_q || clone(EC616_R5_DEMO_GOAL),
              store: true,
              params: {
                algorithm: "bi_rrt",
                seed: 7,
                max_iterations: 1,
                timeout_s: 0.05,
                extra: {
                  path_optimize: false,
                  traj_optimize: false,
                  collision_replan_attempts: 1,
                },
              },
            };
          },
          paramActions: [
            {
              id: "starve",
              label: "恢复饿死参数",
              apply: function (params) {
                params.store = true;
                if (!params.params) params.params = {};
                params.params.max_iterations = 1;
                params.params.timeout_s = 0.05;
                params.params.seed = 7;
                if (!params.params.extra) params.params.extra = {};
                params.params.extra.collision_replan_attempts = 1;
                params.params.extra.path_optimize = false;
              },
            },
          ],
          fields: [
            {
              key: "start",
              label: "起点 (°×6)",
              type: "joints_deg",
              syncJoints: true,
              presets: [
                { label: "双墙演示起点", value: clone(EC616_R5_DEMO_START) },
              ],
            },
            {
              key: "goal",
              label: "终点 (°×6)",
              type: "joints_deg",
              syncJoints: true,
              presets: [
                { label: "双墙演示终点", value: clone(EC616_R5_DEMO_GOAL) },
              ],
            },
            {
              key: "params.seed",
              label: "seed",
              type: "number",
            },
            {
              key: "params.max_iterations",
              label: "max_iterations",
              type: "number",
              step: 1,
              presets: [
                { label: "1（饿死）", value: 1 },
                { label: "8000", value: 8000 },
              ],
            },
            {
              key: "params.timeout_s",
              label: "timeout_s",
              type: "number",
              step: 0.01,
              presets: [
                { label: "0.05", value: 0.05 },
                { label: "60", value: 60 },
              ],
            },
            {
              key: "store",
              label: "写入 last",
              type: "boolean",
              hint: "必须开，G6 读 last_result / last_plan_params",
            },
          ],
          after: function (ctx, data) {
            ctx.g6_plan_fail =
              window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "g6_diagnose",
          title: "④ G6 诊断（冻结包）",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G6" },
          expectBodyOk: true,
          hint: "期望 gate=DIAGNOSED，reason_codes 含 TIMEOUT/NO_PATH/COLLISION 等",
          defaults: { params: {} },
          fields: [
            {
              key: "params.reseed_retry",
              label: "换种子重试",
              type: "boolean",
              hint: "本步保持关，只诊断",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g6_diagnose = p;
            var rep = (p && p.report) || {};
            var codes = rep.reason_codes || [];
            if (!codes.length)
              throw new Error("G6 未返回 reason_codes");
            if (codes.length === 1 && codes[0] === "OK")
              throw new Error("期望失败诊断码，却得到 OK（上一步规划是否真失败？）");
            if (String(rep.gate || "") !== "DIAGNOSED")
              throw new Error("期望 gate=DIAGNOSED，得到 " + (rep.gate || "?"));
          },
        },
        {
          id: "g6_reseed",
          title: "⑤ G6 换种子重试",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G6" },
          expectBodyOk: true,
          hint: "reseed_retry：放宽 timeout/iters，seed+=stride；期望 RETRY_PASS",
          defaults: {
            params: {
              reseed_retry: true,
              seed_stride: 10007,
              timeout_s: 60,
              max_iterations: 8000,
              path_optimize: true,
            },
          },
          fields: [
            {
              key: "params.reseed_retry",
              label: "换种子重试",
              type: "boolean",
            },
            {
              key: "params.new_seed",
              label: "指定 new_seed",
              type: "number",
              hint: "空= last_seed + stride",
              placeholder: "可选",
            },
            {
              key: "params.seed_stride",
              label: "seed_stride",
              type: "number",
              step: 1,
              presets: [
                { label: "10007", value: 10007 },
                { label: "1", value: 1 },
              ],
            },
            {
              key: "params.timeout_s",
              label: "重试 timeout_s",
              type: "number",
              step: 5,
              presets: [
                { label: "60", value: 60 },
                { label: "120", value: 120 },
              ],
            },
            {
              key: "params.max_iterations",
              label: "重试 max_iterations",
              type: "number",
              step: 1000,
              presets: [
                { label: "8000", value: 8000 },
                { label: "15000", value: 15000 },
              ],
            },
            {
              key: "params.path_optimize",
              label: "R5 path_optimize",
              type: "boolean",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g6_reseed = p;
            var rep = (p && p.report) || {};
            if (String(rep.gate || "") !== "RETRY_PASS")
              throw new Error(
                "期望 gate=RETRY_PASS，得到 " +
                  (rep.gate || "?") +
                  " · " +
                  ((rep.reason_codes || []).join(",") || "")
              );
          },
        },
        {
          id: "g6_ok",
          title: "⑥ 再诊断（应 OK）",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G6" },
          expectBodyOk: true,
          hint: "确认冻结包现为成功规划",
          defaults: { params: {} },
          fields: [],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g6_ok = p;
            var codes = ((p && p.report) || {}).reason_codes || [];
            if (codes.indexOf("OK") < 0)
              throw new Error(
                "期望 reason_codes 含 OK，得到 " + (codes.join(",") || "?")
              );
          },
        },
      ],
    },
    {
      id: "ec616_gplus_g7",
      title: "G7 接近/撤离段模板",
      paramsVersion: "2026-12-02-g7",
      summary:
        "服务端段模板：空场景短段 → G7 生成接近/过程/撤离并分段规划合并 → 导出契约带 contract_version。差在可复用工艺段，不是 MES。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          defaults: { id: "elite_ec616" },
          fields: [
            {
              key: "id",
              label: "构型",
              type: "select",
              options: ["elite_ec616", "elite_cs66", "demo_6r"],
              hint: "G7 请保持 elite_ec616",
            },
          ],
          after: function (ctx) {
            ctx.start_q = clone(EC616_R3_START);
            ctx.goal_q = clone(EC616_R3_GOAL);
          },
        },
        {
          id: "scene",
          title: "② 应用空场景",
          op: "POST /api/scene/catalog/apply",
          kind: "openapi",
          hint: "短段演示用 empty，避免墙挡接近/撤离",
          defaults: {
            scene_id: "empty",
            persist: true,
            apply_default_pose: false,
          },
          fields: [
            {
              key: "scene_id",
              label: "场景",
              type: "select",
              options: EC616_G4_SCENES,
            },
          ],
        },
        {
          id: "g7_run",
          title: "③ G7 生成并分段规划",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G7" },
          expectBodyOk: true,
          hint: "approach→process→retreat；plan_segments+store_merged 合并为可导出轨迹",
          defaults: function (ctx) {
            return {
              params: {
                start_q: ctx.start_q || clone(EC616_R3_START),
                goal_q: ctx.goal_q || clone(EC616_R3_GOAL),
                approach_blend: 0.15,
                plan_segments: true,
                store_merged: true,
                algorithm: "bi_rrt",
                seed: 7,
                timeout_s: 60,
                max_iterations: 8000,
                path_optimize: true,
              },
            };
          },
          fields: [
            {
              key: "params.start_q",
              label: "过程起点 (°×6)",
              type: "joints_deg",
              syncJoints: true,
              presets: [
                { label: "R3 短段起点", value: clone(EC616_R3_START) },
              ],
            },
            {
              key: "params.goal_q",
              label: "过程终点 (°×6)",
              type: "joints_deg",
              syncJoints: true,
              presets: [
                { label: "R3 短段终点", value: clone(EC616_R3_GOAL) },
              ],
            },
            {
              key: "params.approach_blend",
              label: "接近/撤离比例",
              type: "number",
              step: 0.05,
              min: 0.02,
              max: 0.45,
              presets: [
                { label: "0.15", value: 0.15 },
                { label: "0.25", value: 0.25 },
              ],
            },
            {
              key: "params.plan_segments",
              label: "分段规划",
              type: "boolean",
            },
            {
              key: "params.store_merged",
              label: "合并写入 last 轨迹",
              type: "boolean",
              hint: "开=可供下一步导出",
            },
            {
              key: "params.seed",
              label: "seed",
              type: "number",
            },
            {
              key: "params.timeout_s",
              label: "单段 timeout_s",
              type: "number",
              step: 5,
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g7_run = p;
            var rep = (p && p.report) || {};
            if (String(rep.gate || "") !== "PASS")
              throw new Error(
                "期望 gate=PASS，得到 " +
                  (rep.gate || "?") +
                  " · " +
                  (rep.ui_blurb || "")
              );
            if (String(rep.contract_version || rep.version || "") !== "g7.segment.v1")
              throw new Error(
                "期望 contract_version=g7.segment.v1，得到 " +
                  (rep.contract_version || rep.version || "?")
              );
          },
        },
        {
          id: "g7_export",
          title: "④ 导出契约（含版本号）",
          op: "POST /api/execution/export",
          kind: "openapi",
          expectBodyOk: true,
          hint: "应带 contract_version=g7.segment.v1",
          defaults: {
            adapter_id: "ec616_tt",
            max_commands: 20000,
            require_executable: false,
            tt_t: 0.008,
            max_delta_deg: 2.0,
            stream_max_rad_s: 0.5,
          },
          fields: [
            {
              key: "adapter_id",
              label: "适配器",
              type: "select",
              options: ["ec616_tt", "cs66_servoj", "cs66_trajectory"],
            },
            {
              key: "require_executable",
              label: "强制可执行门禁",
              type: "boolean",
              hint: "演示默认可关；产线建议开",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g7_export = p;
            if (!p || p.ok === false)
              throw new Error((p && p.error) || "导出失败");
            if (String(p.contract_version || "") !== "g7.segment.v1")
              throw new Error(
                "导出缺少 contract_version=g7.segment.v1，得到 " +
                  (p.contract_version || "无")
              );
            if (!(p.n_commands > 0))
              throw new Error("导出 commands 为空（G7 是否 store_merged？）");
          },
        },
      ],
    },
    {
      id: "ec616_gplus_g8",
      title: "G8 R8 深化同题对比",
      paramsVersion: "2026-12-02-g8",
      summary:
        "离线：load → R8 status → G8 run 产出 local vs MoveIt KPI 表头。真 OMPL 同场景填表需 Linux ROS（见 ec616_r8_headless_plan）。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          hint: "点「运行此步」；期望 elite_ec616。失败：Planner 未连接。",
          defaults: { id: "elite_ec616" },
          fields: [
            {
              key: "id",
              label: "构型",
              type: "select",
              options: ["elite_ec616", "elite_cs66", "demo_6r"],
              hint: "G8 请保持 elite_ec616",
            },
          ],
        },
        {
          id: "r8_status",
          title: "② R8 工作区状态",
          op: "GET /api/r8/status",
          kind: "openapi",
          expectBodyOk: false,
          hint: "只读；期望 JSON（move_group 可有可无）。无 ROS 仍可继续③。失败：整段 404→无 R8 路由。",
          defaults: {},
          fields: [],
          after: function (ctx, data) {
            ctx.r8_status = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "g8_run",
          title: "③ G8 离线 KPI 骨架",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G8" },
          expectBodyOk: true,
          hint: "期望 report.kpi_skeleton 表头；真规划不在这步。失败：G8 未注册→升级 Planner。",
          defaults: { params: {} },
          fields: [],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g8_run = p;
            var rep = (p && p.report) || {};
            if (!rep.kpi_skeleton)
              throw new Error(
                "期望 report.kpi_skeleton；得到 " +
                  (rep.r8_status ? "仅有 r8_status" : "?")
              );
          },
        },
        {
          id: "g8_meta",
          title: "④ 读 G8 模块说明",
          op: "GET /api/gplus/modules/{module_id}",
          kind: "openapi",
          pathParams: { module_id: "G8" },
          expectBodyOk: false,
          hint: "核对 ui_hint；有 ROS 时再去 MoveIt/headless_plan 填 KPI 行。失败：404=无 G+。",
          defaults: {},
          fields: [],
        },
      ],
    },
    {
      id: "ec616_gplus_g9",
      title: "G9 TOPP 重赋时插件",
      paramsVersion: "2026-12-02-g9c",
      summary:
        "旁路插件：规划固定几何 → TOPP-lite → TOPP-torque 对比（力矩可行化）→ 白盒报告 → restore。几何不变；勿与 R9 CHOMP 混淆。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          defaults: { id: "elite_ec616" },
          fields: [
            {
              key: "id",
              label: "构型",
              type: "select",
              options: ["elite_ec616", "elite_cs66", "demo_6r"],
              hint: "G9 请保持 elite_ec616",
            },
          ],
          after: function (ctx) {
            ctx.start_q = clone(EC616_R3_START);
            ctx.goal_q = clone(EC616_R3_GOAL);
          },
        },
        {
          id: "scene",
          title: "② 应用空场景",
          op: "POST /api/scene/catalog/apply",
          kind: "openapi",
          hint: "G9 用 empty 避免挡路；期望 apply ok。失败：scene_id 拼写错。",
          defaults: {
            scene_id: "empty",
            persist: true,
            apply_default_pose: false,
          },
          fields: [
            {
              key: "scene_id",
              label: "场景",
              type: "select",
              options: EC616_G4_SCENES,
            },
          ],
        },
        {
          id: "plan",
          title: "③ 规划路径（几何）",
          op: "POST /api/plan/run",
          kind: "openapi",
          expectBodyOk: true,
          hint: "得到无碰 path；后续 G9 只改时间律",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_R3_START),
              goal: ctx.goal_q || clone(EC616_R3_GOAL),
              store: true,
              params: {
                algorithm: "bi_rrt",
                seed: 7,
                max_iterations: 8000,
                timeout_s: 60,
                extra: { path_optimize: true, traj_optimize: false },
              },
            };
          },
          fields: [
            {
              key: "start",
              label: "起点 (°×6)",
              type: "joints_deg",
              syncJoints: true,
              presets: [
                { label: "R3 短段起点", value: clone(EC616_R3_START) },
              ],
            },
            {
              key: "goal",
              label: "终点 (°×6)",
              type: "joints_deg",
              syncJoints: true,
              presets: [
                { label: "R3 短段终点", value: clone(EC616_R3_GOAL) },
              ],
            },
            {
              key: "store",
              label: "写入 last",
              type: "boolean",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g9_plan = p;
            if (!p || p.success === false)
              throw new Error((p && p.metrics && p.metrics.message) || "规划未成功");
          },
        },
        {
          id: "g9_topp",
          title: "④ G9 TOPP 重赋时",
          op: "POST /api/gplus/modules/{module_id}/run",
          kind: "openapi",
          pathParams: { module_id: "G9" },
          expectBodyOk: true,
          hint: "profile+正反向扫描；期望 gate=PASS/WARN，并带 peaks",
          defaults: {
            params: {
              profile: "demo",
              dt: 0.02,
              densify_step: 0.08,
              store: true,
              verify_collision: true,
              check_executable: true,
              snapshot_baseline: true,
              compare_only: false,
            },
          },
          fields: [
            {
              key: "params.profile",
              label: "限幅 profile",
              type: "select",
              options: ["lab", "demo", "aggressive"],
              hint: "lab=0.4/0.5 · demo=0.8/1.2 · aggressive=1.2/2.0",
            },
            {
              key: "params.v_max",
              label: "v_max 覆盖 (可选)",
              type: "number",
              step: 0.1,
              optional: true,
              presets: [
                { label: "用 profile", value: null },
                { label: "0.8", value: 0.8 },
                { label: "0.4 实验室", value: 0.4 },
              ],
            },
            {
              key: "params.a_max",
              label: "a_max 覆盖 (可选)",
              type: "number",
              step: 0.1,
              optional: true,
              presets: [
                { label: "用 profile", value: null },
                { label: "1.2", value: 1.2 },
                { label: "0.5 实验室", value: 0.5 },
              ],
            },
            {
              key: "params.dt",
              label: "采样 dt (s)",
              type: "number",
              step: 0.005,
            },
            {
              key: "params.check_executable",
              label: "R3 可执行性",
              type: "boolean",
            },
            {
              key: "params.compare_only",
              label: "仅对比不覆盖",
              type: "boolean",
            },
            {
              key: "params.store",
              label: "写入 last_trajectory",
              type: "boolean",
            },
            {
              key: "params.verify_collision",
              label: "碰撞复核",
              type: "boolean",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g9_topp = p;
            var rep = (p && p.report) || {};
            var gate = String(rep.gate || "");
            if (gate !== "PASS" && gate !== "WARN")
              throw new Error(
                "期望 gate=PASS/WARN，得到 " + gate + " · " + (rep.ui_blurb || "")
              );
            if (String(rep.plugin || "") !== "g9.topp_lite.v1")
              throw new Error(
                "期望 plugin=g9.topp_lite.v1，得到 " + (rep.plugin || "?")
              );
            if (!(rep.duration_after_s > 0))
              throw new Error("TOPP 未返回有效 duration_after_s");
            if (!rep.peaks || rep.peaks.qd_max_rad_s == null)
              throw new Error("期望报告含 peaks.qd_max_rad_s");
            if (!rep.baseline_snapshotted && !rep.compare_only)
              throw new Error("期望 baseline_snapshotted=true（供 restore）");
          },
        },
        {
          id: "g9_topp_torque",
          title: "④b TOPP-torque 力矩可行化",
          op: "POST /api/plan/topp-retime",
          kind: "openapi",
          expectBodyOk: true,
          hint:
            "method=topp_torque；compare_only 对比 lite 时长；urdf 对角动力学默认可干跑",
          defaults: {
            compare_only: true,
            snapshot_baseline: false,
            store: false,
            profile: "demo",
            method: "topp_torque",
            dynamics_source: "urdf",
            tau_max: 35,
            check_executable: false,
            verify_collision: false,
          },
          fields: [
            {
              key: "method",
              label: "赋时方法",
              type: "select",
              options: ["topp_torque", "topp_lite"],
            },
            {
              key: "dynamics_source",
              label: "动力学来源",
              type: "select",
              options: ["urdf", "identified"],
              hint: "identified 需先 G11 落盘；干跑用 urdf",
            },
            {
              key: "tau_max",
              label: "tau_max (Nm)",
              type: "number",
              step: 1,
            },
            {
              key: "compare_only",
              label: "仅对比不覆盖",
              type: "boolean",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g9_topp_torque = p;
            var rep = (p && p.report) || {};
            var gate = String(rep.gate || "");
            if (gate !== "PASS" && gate !== "WARN")
              throw new Error(
                "TOPP-torque 期望 PASS/WARN，得到 " +
                  gate +
                  " · " +
                  (rep.ui_blurb || "")
              );
            if (String(rep.method || "") !== "topp_torque")
              throw new Error("期望 method=topp_torque");
            if (rep.peak_tau_max_nm == null)
              throw new Error("期望 peak_tau_max_nm");
            var liteDur =
              ctx.g9_topp &&
              ctx.g9_topp.report &&
              ctx.g9_topp.report.duration_after_s;
            var torqueDur = rep.duration_after_s;
            if (liteDur > 0 && torqueDur > 0 && torqueDur < liteDur * 0.99)
              throw new Error(
                "期望 TOPP-torque 不短于 lite（" +
                  torqueDur +
                  " < " +
                  liteDur +
                  "）"
              );
            ctx.g9_duration_hint =
              "lite=" +
              (liteDur != null ? Number(liteDur).toFixed(3) : "?") +
              "s · torque=" +
              Number(torqueDur).toFixed(3) +
              "s · peak|τ|=" +
              Number(rep.peak_tau_max_nm).toFixed(2) +
              "Nm · scale=" +
              (rep.scale_factor != null ? rep.scale_factor : rep.topp && rep.topp.scale_factor);
          },
        },
        {
          id: "g9_last",
          title: "⑤ 读取白盒 TOPP 报告",
          op: "GET /api/plan/last/topp-retime",
          kind: "openapi",
          expectBodyOk: false,
          hint: "核对 last_g9_topp 与 ④ 一致",
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g9_last = p;
            if (!p || String(p.plugin || "") !== "g9.topp_lite.v1")
              throw new Error("白盒 last/topp-retime 缺 plugin");
            if (!(p.duration_after_s > 0))
              throw new Error("白盒报告缺 duration_after_s");
          },
        },
        {
          id: "g9_restore",
          title: "⑥ 恢复基线轨迹",
          op: "POST /api/plan/topp-retime/restore",
          kind: "openapi",
          expectBodyOk: true,
          hint: "把 last_trajectory 换回 G9 前快照",
          defaults: {},
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g9_restore = p;
            var rep = (p && p.report) || {};
            if (String(rep.gate || "") !== "RESTORED")
              throw new Error(
                "期望 gate=RESTORED，得到 " + (rep.gate || "?") + " · " + (rep.ui_blurb || "")
              );
          },
        },
      ],
    },
    {
      id: "ec616_gplus_g11",
      title: "G11 动力学辨识",
      paramsVersion: "2026-12-03-g11-no-ar",
      summary:
        "加载 → 弱→强激励档（小行程抬高 ω；中心默认抬高约 8cm 防碰桌）→ 导出 → pull 采 τ → identify → analyze。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          hint: "辨识落盘写入当前构型 dynamics.yaml。失败：Planner 未启动。",
          defaults: { id: "elite_ec616" },
          fields: [
            {
              key: "id",
              label: "构型",
              type: "select",
              options: ["elite_ec616", "elite_cs66", "demo_6r"],
              hint: "G11 请保持 elite_ec616",
            },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            var profile = (p && p.profile) || p || {};
            if (Array.isArray(profile.start_q) && profile.start_q.length)
              ctx.start_q = profile.start_q;
            if (Array.isArray(profile.goal_q) && profile.goal_q.length)
              ctx.goal_q = profile.goal_q;
          },
        },
        {
          id: "g11_excitation",
          title: "② 专用激励发生器",
          op: "POST /api/model/dynamics/excitation",
          kind: "openapi",
          expectBodyOk: true,
          hint:
            "无接近/回程：center=当前角即起点；时长微调使终点贴近起点。强度档只改 amp/ω/v/a。",
          defaults: function (ctx) {
            var base = ctx.start_q || clone(EC616_START);
            var body = {
              center_q: clone(base),
              approach_from: clone(base),
              intensity: "strong",
              duration_s: 6.0,
              dt: 0.02,
              amplitude_rad: clone(G11_INTENSITY_PRESETS.strong.amplitude_rad),
              omega_rad_s: clone(G11_INTENSITY_PRESETS.strong.omega_rad_s),
              phase_rad: [0, 0, 0, 0, 0, 0],
              v_max: G11_INTENSITY_PRESETS.strong.v_max,
              a_max: G11_INTENSITY_PRESETS.strong.a_max,
              limit_margin_deg: 5.0,
              include_approach: false,
              approach_duration_s: 1.5,
              include_return: false,
              return_duration_s: 1.5,
              require_collision_ok: true,
              store: true,
            };
            return applyG11Intensity(body, body.intensity);
          },
          fields: [
            {
              key: "intensity",
              label: "激励强度",
              type: "select",
              options: G11_INTENSITY_LEVELS.slice(),
              optionLabels: G11_INTENSITY_LABELS,
              optionTitles: G11_INTENSITY_TITLES,
              title: "从弱到强选择；非「自定义」时服务端按档位覆盖 amp/ω/v/a/duration",
              hint: "推荐「强」；辨识仍弱再升「最强」。自定义可手改下方参数。",
            },
            {
              key: "center_q",
              label: "激励中心 center_q (rad×6)",
              type: "json",
              syncJoints: true,
              hint: "同步为当前关节角：无接近段时即激励起点与振荡中心",
            },
            {
              key: "approach_from",
              label: "接近起点 approach_from (rad×6)",
              type: "json",
              syncJoints: true,
              hint: "仅 include_approach=true 时生效；默认关闭接近段",
            },
            {
              key: "duration_s",
              label: "激励时长 duration_s",
              type: "number",
              hint: "档位会覆盖；选「自定义」后可手改",
            },
            { key: "dt", label: "dt (s)", type: "number" },
            {
              key: "amplitude_rad",
              label: "amplitude_rad (rad×6)",
              type: "json",
              hint: "档位回填；超限会自动收缩，②跑完后写回实际值",
            },
            {
              key: "omega_rad_s",
              label: "omega_rad_s (rad/s×6)",
              type: "json",
              hint: "档位回填；超 v/a 自动降频，②跑完后写回实际值",
            },
            {
              key: "phase_rad",
              label: "phase_rad (rad×6)",
              type: "json",
              hint: "无接近时服务端会置 0/π 使 q(0)=center",
            },
            {
              key: "v_max",
              label: "v_max (rad/s)",
              type: "number",
              hint: "档位覆盖；自定义时可手改",
            },
            {
              key: "a_max",
              label: "a_max (rad/s²)",
              type: "number",
              hint: "档位覆盖；自定义时可手改",
            },
            {
              key: "limit_margin_deg",
              label: "limit_margin_deg",
              type: "number",
              hint: "关节限位内缩 (°)",
            },
            {
              key: "include_approach",
              label: "include_approach",
              type: "boolean",
              hint: "默认 false；当前位置即起点",
            },
            {
              key: "approach_duration_s",
              label: "approach_duration_s",
              type: "number",
            },
            {
              key: "include_return",
              label: "include_return",
              type: "boolean",
              hint: "默认 false；靠时长微调使终点≈起点，无需回程裁剪",
            },
            {
              key: "return_duration_s",
              label: "return_duration_s",
              type: "number",
            },
            {
              key: "require_collision_ok",
              label: "require_collision_ok",
              type: "boolean",
              hint: "碰撞复核失败则拒绝发布轨迹",
            },
            { key: "store", label: "store（供 export）", type: "boolean" },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || {};
            ctx.excitation = p;
            if (Array.isArray(p.start_q)) ctx.start_q = p.start_q;
            else if (Array.isArray(p.center_q)) ctx.start_q = p.center_q;
            if (Array.isArray(p.end_q)) ctx.goal_q = p.end_q;
            if (!p.ok && p.ok !== undefined)
              throw new Error(p.error || p.message || "激励生成失败");
            if (p.collision_verify && p.collision_verify.ok === false)
              throw new Error("激励轨迹碰撞复核未通过");
            // Echo applied defaults (post nudge/clamp/cap) back into step form store.
            ctx._g11_excitation_echo = {
              intensity: p.intensity || p.intensity_key,
              center_q: p.center_q,
              amplitude_rad: p.amplitude_rad,
              omega_rad_s: p.omega_rad_s,
              phase_rad: p.phase_rad,
              duration_s: p.duration_s,
              v_max: p.v_max,
              a_max: p.a_max,
              dt: p.dt,
            };
            var sw =
              (p.safety && p.safety.warnings) ||
              p.warnings ||
              (p.trajectory && p.trajectory.warnings) ||
              [];
            if (sw && sw.length) {
              ctx._g11_excitation_safety = sw;
              console.info("[G11] excitation safety:", sw.join(" | "));
            }
          },
        },
        {
          id: "export",
          title: "③ 导出 EC 方言",
          op: "POST /api/execution/export",
          kind: "openapi",
          hint: "翻译②的激励 TimedTrajectory → ec616_tt；max_delta 再限单步跳变。",
          defaults: {
            adapter_id: "ec616_tt",
            max_commands: 20000,
            require_executable: false,
            max_delta_deg: 2.0,
          },
          fields: [
            {
              key: "adapter_id",
              label: "adapter_id",
              type: "select",
              options: ["ec616_tt", "cs66_servoj", "cs66_trajectory"],
            },
            { key: "max_commands", label: "max_commands", type: "number" },
            { key: "tt_t", label: "tt_t (s，可选)", type: "number" },
            {
              key: "max_delta_deg",
              label: "max_delta_deg",
              type: "number",
              hint: "单步最大 |Δq| (°)；安全硬限之一",
            },
            { key: "require_executable", label: "require_executable", type: "boolean" },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || {};
            ctx.commands = p.commands || [];
            ctx.nominal = p.nominal || [];
            ctx.export = p;
            if (!ctx.commands.length)
              throw new Error("export 无 commands；请先成功跑②激励且 store=true");
          },
        },
        {
          id: "g11_pull",
          title: "④ 执行并采集样本",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          hint:
            "执行③的 TT；sample_dynamics 旁路采 τ。真机：连接+Arm，取消 dry_run；R2 soft-limit/跟踪/急停仍生效。",
          defaults: function (ctx, opts) {
            var body = {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: !opts.live,
              analyze: false,
              sample_dynamics: true,
              dynamics_include_gravity: true,
              adapter_id: "ec616_tt",
              e_max_deg: 8,
              fault_debounce: 8,
              monitor_stale_s: 0.5,
              tt_overrun_s: 2.0,
              tt_lead_samples: 6,
              commands: ctx.commands || null,
            };
            if (opts.robot_ip) body.robot_ip = opts.robot_ip;
            return body;
          },
          fields: [
            {
              key: "dry_run",
              label: "dry_run（勾选=仿真不写真机）",
              type: "boolean",
              hint: "真机请取消勾选，或勾选顶栏「真机执行」",
            },
            {
              key: "sample_dynamics",
              label: "sample_dynamics（执行中采 τ）",
              type: "boolean",
              hint: "G11 必须 true；旁路读 monitor，不改 TT",
            },
            {
              key: "dynamics_include_gravity",
              label: "dynamics_include_gravity",
              type: "boolean",
              hint: "dry_run 合成 τ；单频正弦请 false（与 sin/cos(q) 共线会吞掉 I）",
            },
            {
              key: "analyze",
              label: "analyze（跟踪评分，建议 false）",
              type: "boolean",
              hint: "G11 关注动力学 samples；跟踪分析留给 R1/G1",
            },
            { key: "adapter_id", label: "adapter_id", type: "string" },
            {
              key: "robot_ip",
              label: "robot_ip（可空=用侧栏已连接 IP）",
              type: "string",
            },
            { key: "e_max_deg", label: "e_max_deg", type: "number" },
            { key: "fault_debounce", label: "fault_debounce", type: "number" },
            { key: "monitor_stale_s", label: "monitor_stale_s", type: "number" },
            {
              key: "tt_overrun_s",
              label: "tt_overrun_s（落后容差秒）",
              type: "number",
            },
            {
              key: "tt_lead_samples",
              label: "tt_lead_samples（缓冲超前点数）",
              type: "number",
            },
            { key: "timeout_s", label: "timeout_s", type: "number" },
            { key: "commands", label: "commands（可 Raw 编辑）", type: "json" },
          ],
          after: function (ctx, data) {
            var p = data && data.result ? data.result : data;
            if (p && p.response_json) p = p.response_json;
            var ex = (p && p.execution) || p || {};
            var dyn =
              (p && p.dynamics) ||
              (ex && ex.dynamics) ||
              null;
            ctx.pull = p;
            ctx.measured = ex.measured || [];
            ctx.stop_reason = ex.stop_reason || (p && p.stop_reason);
            ctx.dynamics_record = dyn;
            ctx.samples = (dyn && dyn.samples) || [];
            // Prefer corrected unit from pack_dynamics (integer stairs → permille).
            ctx.tau_unit = (dyn && dyn.tau_unit) || "nm";
            ctx.tau_unit_declared =
              (dyn && dyn.tau_unit_declared) || ctx.tau_unit;
            ctx.dynamics_source =
              (dyn && dyn.source) ||
              (ex && ex.dry_run ? "dry_run" : "live") ||
              "dry_run";
            ctx.synthetic_truth = dyn && dyn.synthetic_truth;
            if (!ctx.samples.length)
              throw new Error(
                (dyn && (dyn.error || (dyn.warnings && dyn.warnings[0]))) ||
                  "pull 未采到 dynamics samples；请确认 sample_dynamics=true"
              );
          },
        },
        {
          id: "g11_identify",
          title: "⑤ 本地辨识 identify",
          op: "POST /api/model/dynamics/identify",
          kind: "openapi",
          expectBodyOk: true,
          hint:
            "用④的 samples 试算 OLS/RLS；tau_unit 跟④校正结果（常见 permille）。单频+重力共线时自动回退/钳位。默认不落盘。",
          defaults: function (ctx) {
            return {
              samples: ctx.samples || [],
              method: "ols",
              tau_unit: ctx.tau_unit || "permille",
              include_gravity: true,
              persist: false,
              dry_run: false,
            };
          },
          fields: [
            { key: "samples", label: "samples", type: "json" },
            {
              key: "method",
              label: "辨识算法 method",
              type: "select",
              options: ["ols", "rls"],
              title:
                "OLS：整批最小二乘，离线批数据首选。RLS：递推最小二乘（带遗忘因子），适合流式/时变，批数据上结果接近 OLS。",
              hint: "悬停选项可看 OLS / RLS 简介；默认 ols。",
              optionTitles: {
                ols:
                  "OLS（Ordinary Least Squares）：对全部采样一次求解 min‖Xβ−τ‖²。批处理、实现简单，适合离线辨识；对噪声敏感度取决于激励是否充分。",
                rls:
                  "RLS（Recursive Least Squares）：逐样本更新参数，可选遗忘因子跟踪缓变。适合在线/流式；本实现为批上递推，静态数据结果与 OLS 接近。",
              },
            },
            {
              key: "tau_unit",
              label: "tau_unit（跟④；整数台阶多为 permille）",
              type: "select",
              options: ["permille", "nm"],
            },
            {
              key: "include_gravity",
              label: "include_gravity",
              type: "boolean",
              hint: "单频正弦默认关；开时若与 qdd 共线会自动回退",
            },
            { key: "persist", label: "persist", type: "boolean" },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data);
            if (!p && data && data.result) {
              p = data.result.response_json || data.result;
            }
            ctx.dynamics_identify = p || data;
            if (p && p.params) ctx.dynamics_params = p.params;
            if (p && p.residual_rms) ctx.dynamics_residual = p.residual_rms;
            var meth =
              (p && p.method) ||
              (data &&
                data.result &&
                data.result.call &&
                data.result.call.request_json &&
                data.result.call.request_json.method);
            if (meth) ctx.dynamics_method = meth;
            if (p && p.ok === false) {
              var msg =
                p.message ||
                (p.failure_detail && p.failure_detail.message) ||
                p.error ||
                "⑤ 辨识质量门禁未通过";
              throw new Error("⑤ 本地辨识失败 · " + msg);
            }
          },
        },
        {
          id: "g11_analyze",
          title: "⑥ G11 交卷 analyze",
          op: "POST /api/gplus/modules/{module_id}/analyze",
          kind: "openapi",
          pathParams: { module_id: "G11" },
          expectBodyOk: true,
          hint:
            "正式交卷：materials.samples 来自④；重跑辨识+gate；默认 persist。method 建议与⑤一致。",
          defaults: function (ctx) {
            return {
              materials: {
                samples: ctx.samples || [],
                tau_unit: ctx.tau_unit || "permille",
                method: ctx.dynamics_method || "ols",
                include_gravity: true,
                dry_run: ctx.dynamics_source === "dry_run",
                persist: true,
                residual_nm_warn: 0.5,
                residual_nm_fail: 2.0,
              },
            };
          },
          fields: [
            {
              key: "materials.method",
              label: "辨识算法 method",
              type: "select",
              options: ["ols", "rls"],
              title:
                "OLS：整批最小二乘，离线批数据首选。RLS：递推最小二乘（带遗忘因子），适合流式/时变，批数据上结果接近 OLS。",
              hint: "悬停选项查看 OLS / RLS 说明。",
              optionTitles: {
                ols:
                  "OLS（Ordinary Least Squares）：对全部采样一次求解 min‖Xβ−τ‖²。批处理、实现简单，适合离线辨识。",
                rls:
                  "RLS（Recursive Least Squares）：逐样本更新参数，可选遗忘因子跟踪缓变；静态批数据上接近 OLS。",
              },
            },
            { key: "materials", label: "materials", type: "json" },
          ],
          after: function (ctx, data) {
            var p = window.ArmClientRecipes.responseJson(data) || data;
            ctx.g11_report = p;
            var rep = (p && p.report) || {};
            ctx.g11_gate = rep.gate;
            if (rep.gate === "FAIL" || (p && p.ok === false)) {
              var msg =
                (p && p.error) ||
                rep.ui_blurb ||
                (rep.failure_detail && rep.failure_detail.message) ||
                "⑥ 交卷质量门禁未通过";
              var joints = Array.isArray(rep.gate_joint_details)
                ? rep.gate_joint_details.join(" | ")
                : "";
              throw new Error(
                "⑥ G11 交卷失败 · gate=" +
                  (rep.gate || "?") +
                  " · " +
                  msg +
                  (joints ? " · " + joints : "")
              );
            }
            if (rep.identification && rep.identification.params)
              ctx.dynamics_params = rep.identification.params;
          },
        },
      ],
    },
  ];

  function listRecipes() {
    return RECIPES.map(function (r) {
      var badge = "";
      if (/_r1_/.test(r.id)) badge = "R1";
      else if (/_r3_/.test(r.id)) badge = "R3";
      else if (/_r4_/.test(r.id)) badge = "R4";
      else if (/_r8_/.test(r.id)) badge = "R8";
      else if (/gplus/.test(r.id)) badge = "G+";
      else if (/_r5_r9_/.test(r.id)) badge = "R5+R9";
      else if (/_r5_/.test(r.id)) badge = "R5";
      return {
        id: r.id,
        title: r.title,
        summary: r.summary,
        profileHint: r.profileHint,
        n_steps: r.steps.length,
        badge: badge,
      };
    });
  }

  function getRecipe(id) {
    return (
      RECIPES.find(function (r) {
        return r.id === id;
      }) || null
    );
  }

  function responseJson(data) {
    if (!data || typeof data !== "object") return null;
    var call = data.result && data.result.call;
    if (call && call.response_json != null) return call.response_json;
    if (data.response_json != null) return data.response_json;
    return data;
  }

  function stepDefaults(step, ctx, opts) {
    if (!step) return {};
    if (typeof step.defaults === "function") {
      try {
        return clone(step.defaults(ctx || {}, opts || {}) || {});
      } catch (e) {
        return {};
      }
    }
    if (step.defaults) return clone(step.defaults);
    return {};
  }

  /** Merge defaults with user override; fill runtime opts for local calls. */
  function resolveParams(step, ctx, opts, override) {
    var base = stepDefaults(step, ctx, opts);
    var merged = deepMerge(base, override || {});
    if (step.kind === "local" && opts) {
      if (merged.base_url == null) merged.base_url = opts.base_url;
      if (merged.timeout_s == null) merged.timeout_s = opts.timeout_s;
      // 顶栏「真机执行」优先：覆盖表单里缓存的 dry_run=true
      if (opts.live) merged.dry_run = false;
      else if (merged.dry_run == null) merged.dry_run = true;
      if (!merged.robot_ip && opts.robot_ip) merged.robot_ip = opts.robot_ip;
    }
    // Pull must not stick the first export: after re-plan/re-export, ctx.commands
    // is new but the passed step's stored body still holds the old stream →
    // live@newStart vs traj@oldStart trips MAX_DELTA even when plan start was synced.
    var path = String(step.localPath || "");
    if (
      path.indexOf("/api/ec616/pull-run") >= 0 ||
      step.id === "pull" ||
      step.id === "g11_pull"
    ) {
      if (ctx && Array.isArray(ctx.commands) && ctx.commands.length) {
        merged.commands = ctx.commands;
      } else {
        merged.commands = null;
      }
      if (step.id === "g11_pull" && merged.sample_dynamics == null) {
        merged.sample_dynamics = true;
      }
    }
    if (
      path.indexOf("/api/ec616/g2/run-scenario") >= 0 ||
      step.id === "g2_inject"
    ) {
      if (ctx && Array.isArray(ctx.commands) && ctx.commands.length) {
        merged.commands = ctx.commands;
      }
    }
    // G1 analyze: never keep a stale empty materials.measured from the first
    // resolveParams (deepMerge lets [] overwrite fresh ctx after pull).
    if (step.id === "g1_analyze") {
      if (!merged.materials || typeof merged.materials !== "object") {
        merged.materials = {};
      }
      if (ctx && Array.isArray(ctx.measured) && ctx.measured.length) {
        merged.materials.measured = ctx.measured;
      }
      if (ctx && Array.isArray(ctx.nominal) && ctx.nominal.length) {
        merged.materials.nominal = ctx.nominal;
      }
      if (ctx && Array.isArray(ctx.commands) && ctx.commands.length) {
        merged.materials.commands = ctx.commands;
      }
      if (ctx && ctx.stop_reason != null) {
        merged.materials.stop_reason = ctx.stop_reason;
      }
      if (ctx && ctx.plan_brief) {
        merged.materials.plan = ctx.plan_brief;
      }
      if (ctx && ctx.pull_e_max_deg != null) {
        merged.materials.e_max_deg = ctx.pull_e_max_deg;
      } else if (
        merged.materials.e_max_deg == null ||
        Number(merged.materials.e_max_deg) < 5
      ) {
        // Avoid sticky recipe cache keeping the old lab-tight 3°.
        merged.materials.e_max_deg = 8;
      }
      if (ctx && ctx.pull_fault_debounce != null) {
        merged.materials.fault_debounce = ctx.pull_fault_debounce;
      }
    }
    // G2 analyze: prefer fresh materials from inject step.
    if (step.id === "g2_analyze") {
      if (ctx && ctx.g2_materials && typeof ctx.g2_materials === "object") {
        merged.materials = clone(ctx.g2_materials);
      } else if (!merged.materials || typeof merged.materials !== "object") {
        merged.materials = {
          scenario_id: "tracking_overdev",
          observed_states: [],
          log_events: [],
          dry_run: true,
        };
      }
    }
    // G5 analyze: prefer materials from prepare steps.
    if (step.id === "g5_analyze_pass") {
      if (ctx && ctx.g5_materials && typeof ctx.g5_materials === "object") {
        merged.materials = clone(ctx.g5_materials);
      }
    }
    if (step.id === "g5_analyze_fail") {
      if (
        ctx &&
        ctx.g5_materials_fail &&
        typeof ctx.g5_materials_fail === "object"
      ) {
        merged.materials = clone(ctx.g5_materials_fail);
      }
    }
    if (step.id === "g11_identify") {
      if (ctx && Array.isArray(ctx.samples) && ctx.samples.length) {
        merged.samples = clone(ctx.samples);
      }
      if (ctx && ctx.tau_unit) merged.tau_unit = ctx.tau_unit;
    }
    if (step.id === "g11_analyze") {
      if (!merged.materials || typeof merged.materials !== "object") {
        merged.materials = {};
      }
      if (ctx && Array.isArray(ctx.samples) && ctx.samples.length) {
        merged.materials.samples = clone(ctx.samples);
      }
      if (ctx && ctx.tau_unit) merged.materials.tau_unit = ctx.tau_unit;
      if (ctx && ctx.dynamics_source) {
        merged.materials.dry_run = ctx.dynamics_source === "dry_run";
      }
    }
    return merged;
  }

  global.ArmClientRecipes = {
    listRecipes: listRecipes,
    getRecipe: getRecipe,
    responseJson: responseJson,
    stepDefaults: stepDefaults,
    resolveParams: resolveParams,
    deepMerge: deepMerge,
    setByPath: setByPath,
    getByPath: getByPath,
    clone: clone,
    G11_INTENSITY_LEVELS: G11_INTENSITY_LEVELS,
    G11_INTENSITY_LABELS: G11_INTENSITY_LABELS,
    G11_INTENSITY_PRESETS: G11_INTENSITY_PRESETS,
    applyG11Intensity: applyG11Intensity,
  };
})(window);
