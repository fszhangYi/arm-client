/** Feature recipes: multi-API compositions (step-by-step or one-shot). */
(function (global) {
  "use strict";

  /**
   * @typedef {{
   *   id: string,
   *   title: string,
   *   op?: string,
   *   hint?: string,
   *   kind?: 'openapi'|'local',
   *   buildBody?: (ctx: any) => any,
   *   localPath?: string,
   *   buildLocal?: (ctx: any, opts: any) => any,
   *   after?: (ctx: any, data: any) => void,
   * }} RecipeStep
   */

  /** @type {Array<{id:string,title:string,summary:string,profileHint?:string,steps:RecipeStep[]}>} */
  const RECIPES = [
    {
      id: "ec616_r1_pull",
      title: "EC616 拉模式闭环 (R1)",
      summary:
        "加载 elite_ec616 → 规划 → 导出 ec616_tt → 本机 TT 执行（默认 dry_run，含 R2 安全门闩）→ analyze。可逐步/一键；连接旁可软件急停。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          hint: "强制 elite_ec616",
          kind: "openapi",
          buildBody: function () {
            return { id: "elite_ec616" };
          },
          after: function (ctx, data) {
            const p = window.ArmClientRecipes.responseJson(data);
            const profile = (p && p.profile) || p || {};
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
          hint: "用构型起终点 + bi_rrt",
          kind: "openapi",
          buildBody: function (ctx) {
            return {
              start: ctx.start_q || [
                3.11804816198, -2.044827751637, 2.061949431599, -1.47262155637,
                1.569749129244, -0.047088983219,
              ],
              goal: ctx.goal_q || [
                3.178000221786, -2.180509647687, 1.852195762094, -1.517022732541,
                1.453126228625, -0.209177710852,
              ],
              params: {
                algorithm: "bi_rrt",
                seed: 7,
                max_iterations: 8000,
                timeout_s: 60,
              },
            };
          },
        },
        {
          id: "export",
          title: "③ 导出 EC 契约",
          op: "POST /api/execution/export",
          hint: "adapter_id=ec616_tt（非 writeServoj）",
          kind: "openapi",
          buildBody: function () {
            return { adapter_id: "ec616_tt", max_commands: 20000 };
          },
          after: function (ctx, data) {
            const p = window.ArmClientRecipes.responseJson(data) || {};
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
          hint: "本机 elite.EC 方言；勾选「真机」才 dry_run=false",
          buildLocal: function (ctx, opts) {
            const body = {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: !opts.live,
              analyze: true,
              adapter_id: "ec616_tt",
              commands: ctx.commands || null,
            };
            const ip = opts.robot_ip || "";
            if (ip) body.robot_ip = ip;
            return body;
          },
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
        "加载 elite_ec616 → 规划 → L1 可执行性 → L1+L2（ec616_tt）→ 收紧 v_lim 期望失败 → export require_executable。纯 Planner HTTP，不连臂。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          hint: "强制 elite_ec616",
          kind: "openapi",
          buildBody: function () {
            return { id: "elite_ec616" };
          },
          after: function (ctx, data) {
            const p = window.ArmClientRecipes.responseJson(data);
            const profile = (p && p.profile) || p || {};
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
          hint: "成功后自动生成轨迹 + L1 可执行性",
          kind: "openapi",
          buildBody: function (ctx) {
            return {
              start: ctx.start_q || [
                3.11804816198, -2.044827751637, 2.061949431599, -1.47262155637,
                1.569749129244, -0.047088983219,
              ],
              goal: ctx.goal_q || [
                3.178000221786, -2.180509647687, 1.852195762094, -1.517022732541,
                1.453126228625, -0.209177710852,
              ],
              params: {
                algorithm: "bi_rrt",
                seed: 7,
                max_iterations: 8000,
                timeout_s: 60,
              },
            };
          },
        },
        {
          id: "l1",
          title: "③ L1 可执行性",
          op: "POST /api/plan/last/trajectory/executability",
          hint: "名义 vel/acc/jerk + 软限位",
          kind: "openapi",
          buildBody: function () {
            return {};
          },
          after: function (ctx, data) {
            ctx.l1 = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "l2",
          title: "④ L1+L2（ec616_tt）",
          op: "POST /api/execution/executability",
          hint: "含 TT 重采样 Δq / 速率",
          kind: "openapi",
          buildBody: function () {
            return { adapter_id: "ec616_tt", include_tt: true };
          },
          after: function (ctx, data) {
            ctx.l2 = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "tight",
          title: "⑤ 收紧 v_lim（期望失败）",
          op: "POST /api/plan/last/trajectory/executability",
          hint: "v_lim=1e-6 → VEL_LIMIT",
          kind: "openapi",
          buildBody: function () {
            return { v_lim: 1e-6, tol_frac: 0 };
          },
          after: function (ctx, data) {
            ctx.tight = window.ArmClientRecipes.responseJson(data) || data;
          },
        },
        {
          id: "export_gate",
          title: "⑥ export 门闩",
          op: "POST /api/execution/export",
          hint: "require_executable=true；正常限幅应 200",
          kind: "openapi",
          buildBody: function () {
            return {
              adapter_id: "ec616_tt",
              max_commands: 20000,
              require_executable: true,
            };
          },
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
        "逐步可见：取固定 scene → PUT 场景 → 规划 → 可执行性 → export → 各注入场景（本机判断 stop_reason）。hil-run 仅 CI 批跑，不在此组合。",
      profileHint: "elite_ec616",
      steps: [
        {
          id: "load",
          title: "① 加载构型",
          op: "POST /api/runtime/load-profile",
          hint: "Planner · elite_ec616",
          kind: "openapi",
          buildBody: function () {
            return { id: "elite_ec616" };
          },
        },
        {
          id: "hil_scene",
          title: "② 取固定障碍场景",
          kind: "local",
          localMethod: "GET",
          localPath: "/api/ec616/hil/scene",
          hint: "客户端 · GET /api/ec616/hil/scene",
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
          hint: "Planner · 固定 r4_pedestal 障碍",
          kind: "openapi",
          buildBody: function (ctx) {
            return ctx.scene || { obstacles: [] };
          },
        },
        {
          id: "plan",
          title: "④ 规划（固定种子）",
          op: "POST /api/plan/run",
          hint: "Planner · bi_rrt seed=7",
          kind: "openapi",
          buildBody: function (ctx) {
            return {
              start: ctx.start_q,
              goal: ctx.goal_q,
              params: {
                algorithm: "bi_rrt",
                seed: ctx.hil_seed || 7,
                max_iterations: 8000,
                timeout_s: 60,
              },
            };
          },
        },
        {
          id: "executability",
          title: "⑤ 可执行性 L1+L2",
          op: "POST /api/execution/executability",
          hint: "Planner · ec616_tt",
          kind: "openapi",
          buildBody: function () {
            return { adapter_id: "ec616_tt", include_tt: true };
          },
        },
        {
          id: "export",
          title: "⑥ 导出 EC 契约",
          op: "POST /api/execution/export",
          hint: "Planner · require_executable",
          kind: "openapi",
          buildBody: function () {
            return {
              adapter_id: "ec616_tt",
              max_commands: 20000,
              require_executable: true,
            };
          },
          after: function (ctx, data) {
            const p = window.ArmClientRecipes.responseJson(data) || {};
            ctx.commands = p.commands || [];
            ctx.nominal = p.nominal || [];
          },
        },
        {
          id: "happy",
          title: "⑦ happy 拉流",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          hint: "客户端判断 · 期望 DONE",
          expectStop: "DONE",
          buildLocal: function (ctx, opts) {
            const body = {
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
        },
        {
          id: "exec_gate",
          title: "⑧ export 门闩（期望 409）",
          kind: "local",
          localPath: "/api/ec616/hil/export-gate",
          hint: "客户端代调 Planner export · 收紧 TT 限幅",
          buildLocal: function (_ctx, opts) {
            return { base_url: opts.base_url, timeout_s: opts.timeout_s };
          },
        },
        {
          id: "mutate_max_delta",
          title: "⑨ 篡改命令 → MAX_DELTA",
          kind: "local",
          localPath: "/api/ec616/hil/mutate",
          hint: "客户端 · 只改 commands，不下发",
          buildLocal: function (ctx) {
            return { inject: "max_delta", commands: ctx.commands || [] };
          },
          after: function (ctx, data) {
            ctx.commands_max_delta = data.commands;
          },
        },
        {
          id: "run_max_delta",
          title: "⑩ 拉流（期望 MAX_DELTA）",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          hint: "客户端 SafetyGate 判定",
          expectStop: "MAX_DELTA",
          buildLocal: function (ctx, opts) {
            return {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: true,
              analyze: true,
              adapter_id: "ec616_tt",
              commands: ctx.commands_max_delta || ctx.commands,
            };
          },
        },
        {
          id: "mutate_soft",
          title: "⑪ 篡改命令 → SOFT_LIMIT",
          kind: "local",
          localPath: "/api/ec616/hil/mutate",
          hint: "客户端 · 只改 commands",
          buildLocal: function (ctx) {
            return { inject: "soft_limit", commands: ctx.commands || [] };
          },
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
          buildLocal: function (ctx, opts) {
            return {
              base_url: opts.base_url,
              timeout_s: opts.timeout_s,
              dry_run: true,
              analyze: true,
              adapter_id: "ec616_tt",
              commands: ctx.commands_soft || ctx.commands,
            };
          },
        },
        {
          id: "run_tracking",
          title: "⑬ 拉流（期望 TRACKING_LAG）",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          hint: "tracking_bias_rad + 紧 e_max · 客户端判定",
          expectStop: "TRACKING_LAG",
          buildLocal: function (ctx, opts) {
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
        },
        {
          id: "run_estop",
          title: "⑭ 拉流（期望 ESTOP）",
          kind: "local",
          localPath: "/api/ec616/pull-run",
          hint: "inject_estop_at_s · 客户端判定",
          expectStop: "ESTOP",
          buildLocal: function (ctx, opts) {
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
        },
      ],
    },
  ];

  function listRecipes() {
    return RECIPES.map(function (r) {
      return {
        id: r.id,
        title: r.title,
        summary: r.summary,
        profileHint: r.profileHint,
        n_steps: r.steps.length,
      };
    });
  }

  function getRecipe(id) {
    return RECIPES.find(function (r) {
      return r.id === id;
    }) || null;
  }

  /** Normalize /api/cases/run (or local) payload → planner response JSON. */
  function responseJson(data) {
    if (!data || typeof data !== "object") return null;
    const call = data.result && data.result.call;
    if (call && call.response_json != null) return call.response_json;
    if (data.response_json != null) return data.response_json;
    return data;
  }

  global.ArmClientRecipes = {
    listRecipes: listRecipes,
    getRecipe: getRecipe,
    responseJson: responseJson,
  };
})(window);
