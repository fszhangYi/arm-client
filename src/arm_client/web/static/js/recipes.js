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
