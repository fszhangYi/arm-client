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
      title: "G11 动力学辨识（骨架）",
      badge: "G+",
      minutes: 2,
      summary: "deferred 占位；Commit B 补 dry_run identify。",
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

    function gplusRecipeTour(recipeId, pickTitle, pickBody, stepsBody, runBody) {
      return [
        {
          title: pickTitle,
          body: pickBody,
          selector: "#recipeSelect",
          wf: "catalog",
          run: async function () {
            if (api.loadCases) await api.loadCases();
            midRecipes();
            selectRecipeById(recipeId);
          },
        },
        {
          title: "步骤卡片与 hint",
          body: stepsBody,
          selector: "#recipeSteps",
          wf: "test",
        },
        {
          title: "逐步 / 一键跑完",
          body: runBody,
          selector: "#btnRecipeRunAll",
          wf: "test",
          nextLabel: "完成",
        },
      ];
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
          title: "逐步 / 一键",
          body: "点哪里：步骤内「运行此步」或 #btnRecipeRunAll。期望：每步右侧/画布有结果。失败：看该步 hint；真机需顶栏「真机执行」+ IP。",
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
        "点哪里：#recipeSelect → ec616_gplus_g1。期望：摘要写 Client 备料链。失败：清单未加载。",
        "点哪里：#recipeSteps ①–⑤。期望：④ pull analyze=false，⑤ G1/analyze 交卷。失败：缺 measured→先跑④。",
        "点哪里：各步「运行此步」或一键。期望：⑤ 有 gate/报告。失败：看 pull hint 与 dry_run。"
      );
    }
    if (id === "recipe_gplus_g2") {
      return gplusRecipeTour(
        "ec616_gplus_g2",
        "选中 G2 安全注入",
        "点哪里：ec616_gplus_g2。期望：含 G2 catalog 与注入步。失败：Client 路由未启。",
        "点哪里：② catalog → ⑥ analyze。期望：剧本失败即通过。失败：未选 demo_id→看⑤ 表单。",
        "点哪里：逐步跑至 analyze。期望：停因与 expect 对齐。失败：真机误开→保持 dry_run。"
      );
    }
    if (id === "recipe_gplus_g3") {
      return gplusRecipeTour(
        "ec616_gplus_g3",
        "选中 G3 门禁",
        "点哪里：ec616_gplus_g3。期望：R3 风格 store+门禁。失败：构型非 elite_ec616。",
        "点哪里：③ PASS → ④ 故意 REJECT → 恢复。期望：④ 失败即成功。失败：未 store 轨迹。",
        "点哪里：按序运行。期望：gate=PASS/REJECT 交替符合 hint。失败：限幅未收紧。"
      );
    }
    if (id === "recipe_gplus_g4") {
      return gplusRecipeTour(
        "ec616_gplus_g4",
        "选中 G4 跑分",
        "点哪里：ec616_gplus_g4。期望：场景多选与门槛步。失败：无 catalog 场景。",
        "点哪里：② bench → ③ 收紧门槛。期望：③ 失败即通过。失败：timeout 过短全超时。",
        "点哪里：一键或分步。期望：成功率指标可读。失败：scene_ids 空且机器慢。"
      );
    }
    if (id === "recipe_gplus_g5") {
      return gplusRecipeTour(
        "ec616_gplus_g5",
        "选中 G5 标定",
        "点哪里：ec616_gplus_g5。期望：fk_self / manual 路径切换。失败：未 load profile。",
        "点哪里：② prepare → analyze 步。期望：材料含 tcp/实测。失败：manual 未填法兰坐标。",
        "点哪里：先 fk_self 演示再可选 manual。期望：残差 gate。失败：门槛过严。"
      );
    }
    if (id === "recipe_gplus_g6") {
      return gplusRecipeTour(
        "ec616_gplus_g6",
        "选中 G6 诊断",
        "点哪里：ec616_gplus_g6。期望：冻结包+换种子。失败：未规划就诊断。",
        "点哪里：③④ 诊断与重试。期望：reason_codes 含 OK。失败：种子未改仍卡死。",
        "点哪里：跑完全链。期望：可解释失败分类。失败：跳过 freeze 步。"
      );
    }
    if (id === "recipe_gplus_g7") {
      return gplusRecipeTour(
        "ec616_gplus_g7",
        "选中 G7 段模板",
        "点哪里：ec616_gplus_g7。期望：approach/process/retreat。失败：场景非 empty。",
        "点哪里：③ G7 run → ④ export。期望：contract_version=g7.segment.v1。失败：未 store_merged。",
        "点哪里：分步运行。期望：n_commands>0。失败：plan_segments 关导致无合并轨迹。"
      );
    }
    if (id === "recipe_gplus_g8") {
      return gplusRecipeTour(
        "ec616_gplus_g8",
        "选中 G8 R8 深化",
        "点哪里：ec616_gplus_g8。期望：status + G8 KPI 骨架。失败：无 G+ 模块。",
        "点哪里：② status → ③ G8 run。期望：kpi_skeleton 表头。失败：以为可离线真规划→需 ROS headless。",
        "点哪里：离线跑到 ④ 即可。期望：了解 local vs MoveIt 行。失败：真机误配在此组合。"
      );
    }
    if (id === "recipe_gplus_g9") {
      return gplusRecipeTour(
        "ec616_gplus_g9",
        "选中 G9 TOPP",
        "点哪里：ec616_gplus_g9。期望：几何 plan 后 G9 只改时间律。失败：与 R9 CHOMP 混淆。",
        "点哪里：④ TOPP → ⑥ restore。期望：peaks+duration；restore=RESTORED。失败：未 snapshot 基线。",
        "点哪里：按序运行。期望：插件 g9.topp_lite.v1。失败：check_executable 开且限幅过严。"
      );
    }
    if (id === "recipe_gplus_g11") {
      return gplusRecipeTour(
        "ec616_gplus_g11",
        "选中 G11 骨架",
        "点哪里：ec616_gplus_g11。期望：deferred 占位三步+备料说明。失败：期待真辨识→等 Commit B。",
        "点哪里：② GET G11 meta → ③ run-offline。期望：mode/warnings 标明占位。失败：404 升级 Planner。",
        "点哪里：跑到 ④ materials。期望：expectBodyOk 可松。失败：强行 analyze 真数据。"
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
