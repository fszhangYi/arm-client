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
      summary:
        "规划 → L1/L2 可执行性 → 收紧限幅 → export 门闩。每步参数可编辑。",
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
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_START),
              goal: ctx.goal_q || clone(EC616_GOAL),
              params: {
                algorithm: "bi_rrt",
                seed: 7,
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
          id: "l1",
          title: "③ L1 可执行性",
          op: "POST /api/plan/last/trajectory/executability",
          kind: "openapi",
          defaults: { tol_frac: 0.02 },
          fields: [
            { key: "v_lim", label: "v_lim（可选）", type: "json" },
            { key: "a_lim", label: "a_lim（可选）", type: "json" },
            { key: "j_lim", label: "j_lim（可选）", type: "number" },
            { key: "tol_frac", label: "tol_frac", type: "number" },
            { key: "strict_jerk", label: "strict_jerk", type: "boolean" },
          ],
          after: function (ctx, data) {
            ctx.l1 = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "l2",
          title: "④ L1+L2（ec616_tt）",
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
          after: function (ctx, data) {
            ctx.l2 = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "tight",
          title: "⑤ 收紧 v_lim（期望失败）",
          op: "POST /api/plan/last/trajectory/executability",
          kind: "openapi",
          defaults: { v_lim: 1e-6, tol_frac: 0 },
          fields: [
            { key: "v_lim", label: "v_lim", type: "number" },
            { key: "a_lim", label: "a_lim", type: "number" },
            { key: "tol_frac", label: "tol_frac", type: "number" },
          ],
          after: function (ctx, data) {
            ctx.tight = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "export_gate",
          title: "⑥ export 门闩",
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
            { key: "stream_max_rad_s", label: "stream_max_rad_s", type: "number" },
            { key: "max_delta_deg", label: "max_delta_deg", type: "number" },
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
          defaults: { id: "elite_ec616" },
          fields: [{ key: "id", label: "profile id", type: "string" }],
        },
        {
          id: "scene",
          title: "② 恢复双墙演示场景",
          op: "POST /api/scene/reload-builtin?persist=true",
          kind: "openapi",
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
      id: "ec616_gplus_server",
      title: "G+ 服务项（G3/G4/G6/G7）",
      summary:
        "仅跑服务端能力：加载 → 规划 → batch server_service。G1/G2/G5 交卷请用「G1 交卷分析」配方。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          kind: "openapi",
          defaults: { id: "elite_ec616" },
          fields: [{ key: "id", label: "构型 id", type: "select", options: ["elite_ec616"] }],
        },
        {
          id: "gplus_dash",
          title: "② G+ 仪表盘",
          op: "GET /api/gplus/dashboard",
          kind: "openapi",
          defaults: {},
          fields: [],
        },
        {
          id: "plan",
          title: "③ 规划一路（供 G3/G6）",
          op: "POST /api/plan/run",
          kind: "openapi",
          defaults: function (ctx) {
            return {
              start: ctx.start_q || clone(EC616_R5_DEMO_START),
              goal: ctx.goal_q || clone(EC616_R5_DEMO_GOAL),
              params: { algorithm: "bi_rrt", seed: 7 },
            };
          },
          fields: [
            { key: "start", label: "start", type: "json", syncJoints: true },
            { key: "goal", label: "goal", type: "json", syncJoints: true },
            { key: "params", label: "params", type: "json" },
          ],
        },
        {
          id: "batch",
          title: "④ 批量服务项",
          op: "POST /api/gplus/batch-offline",
          kind: "openapi",
          hint: "只跑 server_service；不含 G1/G2/G5",
          defaults: {
            only_offline_ready: true,
            params_by_id: {
              G3: { require_executable: true },
              G4: { dry_plan_default: true, run_plan: false },
            },
          },
          fields: [
            { key: "only_offline_ready", label: "only_offline_ready", type: "boolean" },
            { key: "params_by_id", label: "params_by_id", type: "json" },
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
      id: "ec616_gplus_offline",
      title: "G+ 服务项（兼容旧名）",
      summary: "同 ec616_gplus_server。G1 请用 ec616_gplus_g1。",
      profileHint: "elite_ec616",
      steps: [], // filled below
    },
  ];

  // Alias old recipe id to server-only steps
  (function () {
    var server = RECIPES.find(function (r) {
      return r.id === "ec616_gplus_server";
    });
    var legacy = RECIPES.find(function (r) {
      return r.id === "ec616_gplus_offline";
    });
    if (server && legacy) legacy.steps = server.steps.slice();
  })();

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
    if (path.indexOf("/api/ec616/pull-run") >= 0 || step.id === "pull") {
      if (ctx && Array.isArray(ctx.commands) && ctx.commands.length) {
        merged.commands = ctx.commands;
      } else {
        merged.commands = null;
      }
    }
    // G1 analyze: never keep a stale empty materials.measured from the first
    // resolveParams (deepMerge lets [] overwrite fresh ctx after pull).
    if (
      step.id === "g1_analyze" ||
      String(step.op || "").indexOf("/api/gplus/modules/") >= 0
    ) {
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
  };
})(window);
