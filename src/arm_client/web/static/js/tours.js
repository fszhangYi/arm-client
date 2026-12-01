/**
 * Arm Client multi-tour teach catalog.
 */
(function (global) {
  "use strict";

  var CATALOG = [
    {
      id: "quick_start",
      title: "五步验收主路径（推荐）",
      badge: "入门",
      minutes: 3,
      summary: "连接 → 清单 → 功能组合/单测 → 报告，认识控制台骨架。",
    },
    {
      id: "recipes_overview",
      title: "功能组合怎么用",
      badge: "入门",
      minutes: 2,
      summary: "选择组合、改参数、逐步 / 一键执行。",
    },
    {
      id: "recipe_r1",
      title: "R1 真机闭环组合",
      badge: "R1",
      minutes: 3,
      summary: "选中 R1 相关组合，理解 dry_run 与真机开关。",
    },
    {
      id: "recipe_r5_r9",
      title: "R5/R9 一键对比组合",
      badge: "R5",
      minutes: 2,
      summary: "与 Planner 顶栏路径对比同源的功能组合。",
    },
    {
      id: "recipe_r8_smoke",
      title: "R8 API 冒烟",
      badge: "R8",
      minutes: 2,
      summary: "无 ROS 也可：actions / status / recipes / joint_convert。",
    },
    {
      id: "recipe_moveit",
      title: "MoveIt 无头规划组合",
      badge: "MoveIt",
      minutes: 3,
      summary: "专用 REST sync→plan→pull-path；需 move_group。",
    },
    {
      id: "single_api",
      title: "单接口排障",
      badge: "排障",
      minutes: 2,
      summary: "切到单接口页，选 health，发一次请求看结果。",
    },
    {
      id: "prepare_workspace",
      title: "准备工作区",
      badge: "准备",
      minutes: 2,
      summary: "理解准备链与「跳过准备」何时用。",
    },
    {
      id: "robot_connect",
      title: "控箱连接（安全）",
      badge: "真机",
      minutes: 2,
      summary: "填写 IP、连接状态；默认 dry_run，真机需显式勾选。",
    },
    {
      id: "accept_help",
      title: "验收清单与帮助",
      badge: "速查",
      minutes: 1,
      summary: "验收勾选、? 帮助、目标 API 文档。",
    },
  ];

  function list() {
    return CATALOG.slice();
  }

  function getMeta(id) {
    for (var i = 0; i < CATALOG.length; i++) {
      if (CATALOG[i].id === id) return CATALOG[i];
    }
    return null;
  }

  function selectRecipeById(recipeId) {
    var sel = document.getElementById("recipeSelect");
    if (!sel) return false;
    for (var i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === recipeId) {
        sel.value = recipeId;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
    }
    // fuzzy: first option containing token
    for (var j = 0; j < sel.options.length; j++) {
      if ((sel.options[j].value || "").indexOf(recipeId) >= 0) {
        sel.value = sel.options[j].value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
    }
    return false;
  }

  function build(id, api) {
    api = api || {};

    function midRecipes() {
      if (api.setMidTab) api.setMidTab("recipes");
    }
    function midApis() {
      if (api.setMidTab) api.setMidTab("apis");
    }

    if (id === "quick_start") {
      return [
        {
          title: "五步验收路径",
          body: "连接 → 清单 → 准备 → 测试 → 报告。主路径是功能组合。",
          selector: ".workflow-steps",
          wf: "connect",
        },
        {
          title: "① 连接 Planner",
          body: "Base URL 默认 :7050，构型 elite_ec616。请先启动 Arm Planner。",
          selector: "#targetPanel",
          wf: "connect",
        },
        {
          title: "② 加载清单",
          body: "拉取 OpenAPI，供功能组合与单接口共用。",
          selector: "#btnLoad",
          wf: "catalog",
          busy: true,
          nextLabel: "加载中…",
          run: async function () {
            if (api.loadCases) await api.loadCases();
          },
        },
        {
          title: "功能组合主路径",
          body: "中间默认「功能组合」：逐步或一键；参数可改。",
          selector: "#recipesMode",
          wf: "catalog",
          run: async function () {
            midRecipes();
          },
        },
        {
          title: "单接口兜底",
          body: "排障时切「单接口」。演示选 health。",
          selector: "#detailPanel",
          wf: "test",
          run: async function () {
            midApis();
            if (api.selectOp) await api.selectOp("GET /api/health");
          },
        },
        {
          title: "跑一次单测",
          body: "对当前接口发请求，右侧看可视化。",
          selector: "#btnTest",
          wf: "test",
          busy: true,
          nextLabel: "单测中…",
          run: async function () {
            if (api.runSelected) await api.runSelected();
          },
        },
        {
          title: "⑤ 报告与验收",
          body: "看结果面板；顶栏「验收」勾交付项。",
          selector: "#vizPane",
          wf: "report",
          nextLabel: "完成",
        },
      ];
    }

    if (id === "recipes_overview") {
      return [
        {
          title: "功能组合页",
          body: "推荐路径：R1 → R3 → R4 → R5；另有 R8 / MoveIt。",
          selector: "#tabRecipes",
          wf: "catalog",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midRecipes();
          },
        },
        {
          title: "选择组合",
          body: "下拉切换组合；摘要与步骤列表会刷新。",
          selector: "#recipeSelect",
          wf: "test",
        },
        {
          title: "逐步 / 一键",
          body: "可逐步点「运行此步」，或一键跑完。真机需勾选并填 IP。",
          selector: ".recipe-run-row",
          wf: "test",
          nextLabel: "完成",
        },
      ];
    }

    if (id === "recipe_r1") {
      return [
        {
          title: "R1 组合",
          body: "R1 关注真机闭环导出与执行；默认 dry_run 更安全。",
          selector: "#recipeSelect",
          wf: "test",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midRecipes();
            selectRecipeById("r1") || selectRecipeById("ec616_r1");
          },
        },
        {
          title: "看步骤卡片",
          body: "每步对应 OpenAPI 或本地动作；可展开改 JSON。",
          selector: "#recipeSteps",
          wf: "test",
        },
        {
          title: "真机开关",
          body: "未勾选「真机执行」时保持 dry_run。连臂前务必确认 IP。",
          selector: "#recipeLive",
          wf: "test",
          nextLabel: "完成",
        },
      ];
    }

    if (id === "recipe_r5_r9") {
      return [
        {
          title: "R5/R9 对比组合",
          body: "与 Planner 顶栏「路径对比」同源：双墙场景 + optimize-compare。",
          selector: "#recipeSelect",
          wf: "test",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midRecipes();
            selectRecipeById("r5_r9") || selectRecipeById("ec616_r5_r9");
          },
        },
        {
          title: "步骤说明",
          body: "通常含 load-profile、reload 场景、optimize-compare。",
          selector: "#recipeSteps",
          wf: "test",
          nextLabel: "完成",
        },
      ];
    }

    if (id === "recipe_r8_smoke") {
      return [
        {
          title: "R8 冒烟组合",
          body: "无 ROS 也可验证 MoveIt 旁路契约与关节转换。",
          selector: "#recipeSelect",
          wf: "test",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midRecipes();
            selectRecipeById("ec616_r8_api") || selectRecipeById("r8");
          },
        },
        {
          title: "关键步骤",
          body: "actions → status → recipes → joint_convert → recipe smoke。",
          selector: "#recipeSteps",
          wf: "test",
          nextLabel: "完成",
        },
      ];
    }

    if (id === "recipe_moveit") {
      return [
        {
          title: "MoveIt 无头规划组合",
          body: "需 Planner 侧 move_group；步骤含 sync / plan / pull-path。",
          selector: "#recipeSelect",
          wf: "test",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midRecipes();
            selectRecipeById("ec616_r8_headless_plan") ||
              selectRecipeById("headless");
          },
        },
        {
          title: "也可一键 recipe",
          body: "最后一步可直接打 /api/r8/recipes/headless_plan/run。",
          selector: "#recipeSteps",
          wf: "test",
          nextLabel: "完成",
        },
      ];
    }

    if (id === "single_api") {
      return [
        {
          title: "切到单接口",
          body: "功能组合搞不定时，用单接口精确复现。",
          selector: "#tabApis",
          wf: "test",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midApis();
          },
        },
        {
          title: "选中 health",
          body: "只读探活，适合验证连通。",
          selector: "#detailPanel",
          wf: "test",
          run: async function () {
            if (api.selectOp) await api.selectOp("GET /api/health");
          },
        },
        {
          title: "Test",
          body: "发请求；右侧看状态与 JSON。",
          selector: "#btnTest",
          wf: "test",
          busy: true,
          nextLabel: "单测中…",
          run: async function () {
            if (api.runSelected) await api.runSelected();
          },
          nextLabelDone: "完成",
        },
      ];
    }

    if (id === "prepare_workspace") {
      return [
        {
          title: "准备工作区",
          body: "会重置上下文并跑前置链（load-profile、plan 等）。",
          selector: "#btnPrepare",
          wf: "prepare",
          run: async function () {
            if (api.loadCases) await api.loadCases();
          },
        },
        {
          title: "也可跳过",
          body: "已熟悉时可用「跳过准备」，直接单测或跑组合。",
          selector: "#btnSkipPrepare",
          wf: "prepare",
          nextLabel: "完成",
        },
      ];
    }

    if (id === "robot_connect") {
      return [
        {
          title: "控箱 IP",
          body: "真机前填写控箱地址；不写死实验室 IP。",
          selector: "#robotIp",
          wf: "connect",
        },
        {
          title: "连接状态",
          body: "连接/断开只影响客户端执行器，不替代 Planner。",
          selector: "#targetPanel",
          wf: "connect",
        },
        {
          title: "dry_run 默认安全",
          body: "功能组合里「真机执行」默认关。确认现场后再勾选。",
          selector: "#recipeLive",
          wf: "test",
          nextLabel: "完成",
          run: async function () {
            midRecipes();
          },
        },
      ];
    }

    if (id === "accept_help") {
      return [
        {
          title: "帮助",
          body: "? 打开快捷键与流程；可从帮助再进示教目录。",
          selector: "#btnHelp",
          wf: "report",
          run: async function () {
            if (api.openHelpModal) api.openHelpModal();
          },
        },
        {
          title: "验收清单",
          body: "顶栏「验收」勾交付项，状态保存在本机。",
          selector: "#btnAccept",
          wf: "report",
          nextLabel: "完成",
          run: async function () {
            if (api.closeHelpModal) api.closeHelpModal();
          },
        },
      ];
    }

    return build("quick_start", api);
  }

  global.ArmClientTours = {
    list: list,
    getMeta: getMeta,
    build: build,
    defaultId: "quick_start",
  };
})(window);
