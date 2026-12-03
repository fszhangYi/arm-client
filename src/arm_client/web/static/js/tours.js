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
      summary: "选择组合、改参数；示教只介绍逐步，不代跑一键。",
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
    {
      id: "recipe_gplus_g1",
      title: "G1 交卷分析",
      badge: "G+",
      minutes: 4,
      summary: "Client 备料：规划 → 导出 → pull-run → POST G1/analyze。",
    },
    {
      id: "recipe_gplus_g2",
      title: "G2 安全注入交卷",
      badge: "G+",
      minutes: 4,
      summary: "剧本拉取 → 注入采证 → G2 analyze（失败即通过）。",
    },
    {
      id: "recipe_gplus_g3",
      title: "G3 可执行性门禁",
      badge: "G+",
      minutes: 3,
      summary: "规划 store → G3 PASS/REJECT 对照与恢复。",
    },
    {
      id: "recipe_gplus_g4",
      title: "G4 Catalog 跑分",
      badge: "G+",
      minutes: 3,
      summary: "批量场景跑分、门槛收紧与恢复。",
    },
    {
      id: "recipe_gplus_g5",
      title: "G5 标定残差交卷",
      badge: "G+",
      minutes: 4,
      summary: "fk_self / manual 备料 → G5 analyze。",
    },
    {
      id: "recipe_gplus_g6",
      title: "G6 规划诊断与换种子",
      badge: "G+",
      minutes: 3,
      summary: "冻结包诊断 → 换种子重试。",
    },
    {
      id: "recipe_gplus_g7",
      title: "G7 接近/撤离段模板",
      badge: "G+",
      minutes: 3,
      summary: "分段规划合并 → 带 contract_version 导出。",
    },
    {
      id: "recipe_gplus_g8",
      title: "G8 R8 深化同题对比",
      badge: "G+",
      minutes: 2,
      summary: "离线 KPI 表头；真 MoveIt 对比需 ROS。",
    },
    {
      id: "recipe_gplus_g9",
      title: "G9 TOPP 重赋时",
      badge: "G+",
      minutes: 3,
      summary: "几何 path 固定 → TOPP-lite → restore 基线。",
    },
    {
      id: "recipe_gplus_g11",
      title: "G11 动力学辨识",
      badge: "G+",
      minutes: 4,
      summary: "加载→激励发生器→导出→pull 采 τ→identify→analyze。",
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

    function gplusRecipeTour(recipeId, pickTitle, pickBody) {
      var out = [
        {
          title: pickTitle,
          body: pickBody,
          selector: "#recipeSelect",
          wf: "catalog",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midRecipes();
            selectRecipeById(recipeId);
            await new Promise(function (r) {
              setTimeout(r, 200);
            });
          },
        },
        {
          title: "子步骤总览",
          body:
            "点哪里：下方步骤卡片列表。期望：每步有编号标题与 hint。示教不会点「一键跑完」——请听完介绍后自己逐步点「运行此步」。",
          selector: "#recipeSteps",
          wf: "test",
        },
      ];
      var recipe =
        window.ArmClientRecipes && window.ArmClientRecipes.getRecipe
          ? window.ArmClientRecipes.getRecipe(recipeId)
          : null;
      var rsteps = (recipe && recipe.steps) || [];
      for (var i = 0; i < rsteps.length; i++) {
        (function (step, idx, isLast) {
          var n = idx + 1;
          var hint = step.hint || step.op || step.localPath || "按表单默认执行";
          out.push({
            title: "子步骤 " + n + "：" + (step.title || step.id || ""),
            body:
              "点哪里：本卡片右侧「运行此步」（示教不代跑）。\n期望：" +
              hint +
              "\n失败：看本步 hint / 返回 JSON；勿跳步。\n说明：学完后自行从第①步起逐个运行；「一键跑完」仅熟练后验收用。",
            selector: '.recipe-step[data-step-id="' + step.id + '"]',
            wf: "test",
            nextLabel: isLast ? "完成" : "下一子步骤",
            run: async function () {
              var el = document.querySelector(
                '.recipe-step[data-step-id="' + step.id + '"]'
              );
              if (el) {
                try {
                  el.scrollIntoView({ block: "nearest", behavior: "smooth" });
                } catch (e) {}
                el.classList.add("is-tour-focus");
                setTimeout(function () {
                  try {
                    el.classList.remove("is-tour-focus");
                  } catch (e2) {}
                }, 1200);
              }
            },
          });
        })(rsteps[i], i, i === rsteps.length - 1);
      }
      if (!rsteps.length) {
        out.push({
          title: "无步骤定义",
          body: "配方无 steps，请检查 recipes.js。",
          selector: "#recipeSteps",
          wf: "test",
          nextLabel: "完成",
        });
      }
      return out;
    }

    if (id === "quick_start") {
      return [
        {
          title: "五步验收路径",
          body: "点哪里：顶栏五步条。期望：连接→清单→准备→测试→报告顺序变绿。失败：某步未做会一直灰。",
          selector: ".workflow-steps",
          wf: "connect",
        },
        {
          title: "① 连接 Planner",
          body: "点哪里：左侧 Base URL（默认 :7050）与连接区。期望：Planner 已启动且 elite_ec616 可选。失败：超时→检查端口/防火墙。",
          selector: "#targetPanel",
          wf: "connect",
        },
        {
          title: "② 加载清单",
          body: "点哪里：「加载清单」。期望：OpenAPI 列表与功能组合下拉均有内容。失败：未加载则单接口与组合都为空。",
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
          body: "点哪里：中间「功能组合」标签。期望：#recipeSelect 可选 ec616_r* / ec616_gplus_g*。失败：仍显示单接口→再点一次标签。",
          selector: "#recipesMode",
          wf: "catalog",
          run: async function () {
            midRecipes();
          },
        },
        {
          title: "单接口兜底",
          body: "点哪里：「单接口」标签→列表选 GET /api/health。期望：中间出现请求表单。失败：清单未加载→回到②。",
          selector: "#detailPanel",
          wf: "test",
          run: async function () {
            midApis();
            if (api.selectOp) await api.selectOp("GET /api/health");
          },
        },
        {
          title: "跑一次单测",
          body: "点哪里：「Test」。期望：右侧 viz 有 status 与 JSON。失败：红字→看 Base URL 或 Planner 日志。",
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
          body: "点哪里：结果画布 + 顶栏「验收」。期望：能解读一次运行结果并勾选交付项。失败：无结果→回到组合或单测。",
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
          body: "点哪里：「功能组合」标签。期望：见 R 系与 G+（ec616_gplus_g*）组合。失败：先「加载清单」。",
          selector: "#tabRecipes",
          wf: "catalog",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midRecipes();
          },
        },
        {
          title: "选择组合",
          body: "点哪里：#recipeSelect 下拉。期望：摘要区随选项刷新；步骤列表逐步展开。失败：选项空→② 加载清单。",
          selector: "#recipeSelect",
          wf: "test",
        },
        {
          title: "先逐步，勿代跑一键",
          body: "点哪里：各步卡片「运行此步」。期望：理解每步后再自己跑。示教不点「一键跑完」；一键仅熟练后验收。失败：看该步 hint；真机需顶栏勾选。",
          selector: "#recipeSteps",
          wf: "test",
          nextLabel: "完成",
        },
      ];
    }

    if (id === "recipe_r1") {
      return [
        {
          title: "R1 组合",
          body: "点哪里：选 ec616_r1_pull。期望：四步 load→plan→export→pull。失败：选错组合或清单未载。",
          selector: "#recipeSelect",
          wf: "test",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midRecipes();
            selectRecipeById("ec616_r1_pull") || selectRecipeById("r1");
          },
        },
        {
          title: "看步骤卡片",
          body: "点哪里：#recipeSteps 各步 hint。期望：④ pull 默认 dry_run+analyze。失败：未 export 就 pull→commands 空。",
          selector: "#recipeSteps",
          wf: "test",
        },
        {
          title: "真机开关",
          body: "点哪里：#recipeLive / 步骤内 dry_run。期望：未勾真机时不上臂。失败：误勾真机→先确认 IP 与现场。",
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
          body: "点哪里：选 ec616_r5_r9_compare。期望：与 Planner「路径对比」同 API。失败：未 load-profile→③ 会报错。",
          selector: "#recipeSelect",
          wf: "test",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midRecipes();
            selectRecipeById("ec616_r5_r9_compare") || selectRecipeById("r5_r9");
          },
        },
        {
          title: "步骤说明",
          body: "点哪里：② reload 双墙 → ③ optimize-compare（activate=r5_r9）。期望：④ summary 有 before/after。失败：场景未恢复→路点异常。",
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
          body: "点哪里：选 ec616_r8_api。期望：七步 REST 契约可无 ROS 跑通。失败：Planner 无 r8 路由→升级服务端。",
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
          body: "点哪里：③ status 看 move_group；⑦ smoke/run。期望：无 ROS 时 smoke 可失败但前面 GET 应 200。失败：跳步→joint_convert 缺 start_q。",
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

    if (id === "recipe_gplus_g1") {
      return gplusRecipeTour(
        "ec616_gplus_g1",
        "选中 G1 交卷组合",
        "点哪里：#recipeSelect → ec616_gplus_g1。期望：摘要写 Client 备料链。失败：清单未加载。示教只介绍子步骤，不代跑。"
      );
    }
    if (id === "recipe_gplus_g2") {
      return gplusRecipeTour(
        "ec616_gplus_g2",
        "选中 G2 安全注入",
        "点哪里：ec616_gplus_g2。期望：含 catalog 与注入步。失败：Client 路由未启。示教逐步介绍，请自行点「运行此步」。"
      );
    }
    if (id === "recipe_gplus_g3") {
      return gplusRecipeTour(
        "ec616_gplus_g3",
        "选中 G3 门禁",
        "点哪里：ec616_gplus_g3。期望：PASS/REJECT 演示链。失败：构型非 elite_ec616。"
      );
    }
    if (id === "recipe_gplus_g4") {
      return gplusRecipeTour(
        "ec616_gplus_g4",
        "选中 G4 跑分",
        "点哪里：ec616_gplus_g4。期望：场景多选与门槛步。失败：无 catalog 场景。"
      );
    }
    if (id === "recipe_gplus_g5") {
      return gplusRecipeTour(
        "ec616_gplus_g5",
        "选中 G5 标定",
        "点哪里：ec616_gplus_g5。期望：fk_self / manual。失败：未 load profile。"
      );
    }
    if (id === "recipe_gplus_g6") {
      return gplusRecipeTour(
        "ec616_gplus_g6",
        "选中 G6 诊断",
        "点哪里：ec616_gplus_g6。期望：冻结包+换种子。失败：未规划就诊断。"
      );
    }
    if (id === "recipe_gplus_g7") {
      return gplusRecipeTour(
        "ec616_gplus_g7",
        "选中 G7 段模板",
        "点哪里：ec616_gplus_g7。期望：approach/process/retreat。失败：场景非 empty。"
      );
    }
    if (id === "recipe_gplus_g8") {
      return gplusRecipeTour(
        "ec616_gplus_g8",
        "选中 G8 R8 深化",
        "点哪里：ec616_gplus_g8。期望：status + KPI 骨架。失败：勿期待无 ROS 真规划。"
      );
    }
    if (id === "recipe_gplus_g9") {
      return gplusRecipeTour(
        "ec616_gplus_g9",
        "选中 G9 TOPP",
        "点哪里：ec616_gplus_g9。期望：几何 plan 后只改时间律。失败：与 R9 CHOMP 混淆。"
      );
    }
    if (id === "recipe_gplus_g11") {
      return gplusRecipeTour(
        "ec616_gplus_g11",
        "选中 G11 动力学辨识",
        "点哪里：ec616_gplus_g11。期望：激励→export→pull 采 τ→identify→analyze。失败：真机需同步 approach_from+Arm。"
      );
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
