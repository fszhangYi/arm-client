/** Product shell helpers for Arm Client (workflow, toast, theme, coach, demo, accept). */
(function (global) {
  "use strict";

  const PREFS_KEY = "arm_client_prefs_v1";
  const COACH_KEY = "arm_client_coach_v1";
  const ACCEPT_KEY = "arm_client_accept_v1";

  const workflowState = {
    connect: false,
    catalog: false,
    prepare: false,
    test: false,
    report: false,
  };

  const ACCEPT_ITEMS = [
    { id: "connect", title: "Planner 可连接", desc: "Base URL 指向已启动的 Arm Planner" },
    { id: "catalog", title: "清单已加载", desc: "OpenAPI 接口列表可浏览" },
    { id: "prepare", title: "工作区准备或跳过", desc: "准备工作区成功，或明确跳过" },
    { id: "test", title: "至少一次功能验收", desc: "功能组合（推荐）或单接口单测产生结果" },
    { id: "report", title: "报告可解读", desc: "画布 / 结果可视化可读" },
    { id: "r8", title: "R8 API 冒烟（可选）", desc: "功能组合跑通 EC616 R8 API 冒烟（无 ROS 也可）" },
    { id: "shutdown_safe", title: "shutdown 默认拦截", desc: "未勾选「允许 shutdown」时破坏性接口被拦" },
  ];

  const COACH_STEPS = [
    {
      title: "欢迎使用 Arm Client",
      body: "面向 EC616 的本机验收控制台：连上 Planner 后，优先用「功能组合」跑 R1/R3/R4 或 R8 API 冒烟；G+ 交卷请选 ec616_gplus_g1…g11，示教目录有 G+ 专项流程；「单接口」留给排障。",
    },
    {
      title: "加载清单，再跑组合",
      body: "左侧确认 Base URL 与 elite_ec616，点「加载清单」。中间默认是功能组合：可逐步执行，也可一键跑完；每步参数可表单或 Raw JSON 改。",
    },
    {
      title: "示教目录",
      body: "顶栏「示教」含主路径、R1/R5/R8、MoveIt，以及 G+（recipe_gplus_g1…g11）——会高亮 #recipeSelect、步骤与一键运行。",
    },
  ];

  let coachIndex = 0;
  let demoTour = { active: false, wait: null, target: null };

  function $(id) {
    return document.getElementById(id);
  }

  function loadPrefs() {
    try {
      return JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") || {};
    } catch (_) {
      return {};
    }
  }

  function savePrefs(patch) {
    const cur = loadPrefs();
    Object.keys(patch || {}).forEach(function (k) {
      cur[k] = patch[k];
    });
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(cur));
    } catch (_) {}
  }

  function notify(message, kind, ms) {
    const host = $("toastHost");
    if (!host || !message) return;
    const t = document.createElement("div");
    t.className = "toast " + (kind || "info");
    t.textContent = String(message);
    host.appendChild(t);
    const life = ms != null ? ms : kind === "err" ? 5200 : 3200;
    setTimeout(function () {
      t.style.opacity = "0";
      t.style.transition = "opacity 0.2s ease";
      setTimeout(function () {
        if (t.parentNode) t.parentNode.removeChild(t);
      }, 220);
    }, life);
  }

  function setWorkflowSteps(patch, hint) {
    if (patch) {
      Object.keys(patch).forEach(function (k) {
        workflowState[k] = !!patch[k];
      });
    }
    const order = ["connect", "catalog", "prepare", "test", "report"];
    let active = "connect";
    for (let i = 0; i < order.length; i++) {
      if (!workflowState[order[i]]) {
        active = order[i];
        break;
      }
      active = order[i];
    }
    document.querySelectorAll(".workflow-step").forEach(function (el) {
      const step = el.getAttribute("data-step");
      el.classList.toggle("is-done", !!workflowState[step]);
      el.classList.toggle("is-active", step === active);
    });
    if (hint != null) {
      const h = $("workflowHint");
      if (h) h.textContent = hint;
    }
  }

  function focusWorkflowStep(step) {
    const map = {
      connect: "#targetPanel",
      catalog: "#apisPanel",
      prepare: "#btnPrepare",
      test: "#detailPanel",
      report: "#vizPane",
    };
    const el = document.querySelector(map[step] || "#targetPanel");
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (el && el.focus && step === "prepare") {
      try {
        el.focus();
      } catch (_) {}
    }
    document.querySelectorAll(".workflow-step").forEach(function (node) {
      node.classList.toggle("is-active", node.getAttribute("data-step") === step);
    });
  }

  function applyTheme(theme) {
    const t = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    savePrefs({ theme: t });
    const label = t === "light" ? "深色" : "浅色";
    ["btnTheme", "btnAcceptTheme"].forEach(function (id) {
      const b = $(id);
      if (b) b.textContent = label;
    });
  }

  function tickFooterClock() {
    const el = $("footerClock");
    if (!el) return;
    const d = new Date();
    const pad = function (n) {
      return String(n).padStart(2, "0");
    };
    el.textContent =
      d.getFullYear() +
      "-" +
      pad(d.getMonth() + 1) +
      "-" +
      pad(d.getDate()) +
      " " +
      pad(d.getHours()) +
      ":" +
      pad(d.getMinutes()) +
      ":" +
      pad(d.getSeconds());
    el.setAttribute("datetime", d.toISOString());
  }

  async function refreshFooterMeta() {
    const ip = $("footerIp");
    const ver = $("footerVersion");
    try {
      const h = await (await fetch("/api/health")).json();
      if (ver && h.version) ver.textContent = "Arm Client v" + h.version;
      if (ip) {
        const listen = h.listen || window.location.host || "127.0.0.1:7051";
        ip.textContent = "控制台 " + listen;
        ip.title = "本控制台 · 目标 " + (h.default_target || "");
      }
    } catch (_) {
      if (ip) ip.textContent = "控制台 " + (window.location.host || "—");
    }
  }

  function loadAcceptState() {
    try {
      return JSON.parse(localStorage.getItem(ACCEPT_KEY) || "{}") || {};
    } catch (_) {
      return {};
    }
  }

  function saveAcceptState(state) {
    try {
      localStorage.setItem(ACCEPT_KEY, JSON.stringify(state || {}));
    } catch (_) {}
  }

  function renderAcceptList() {
    const host = $("acceptList");
    if (!host) return;
    const st = loadAcceptState();
    host.innerHTML = ACCEPT_ITEMS.map(function (it) {
      const on = !!st[it.id];
      return (
        '<li class="' +
        (on ? "is-done" : "") +
        '"><input type="checkbox" id="acc_' +
        it.id +
        '" data-accept="' +
        it.id +
        '"' +
        (on ? " checked" : "") +
        ' /><label for="acc_' +
        it.id +
        '">' +
        it.title +
        '<span class="accept-desc">' +
        it.desc +
        "</span></label></li>"
      );
    }).join("");
  }

  function markAccept(id, on) {
    const st = loadAcceptState();
    st[id] = on !== false;
    saveAcceptState(st);
  }

  function openAcceptModal() {
    renderAcceptList();
    const t = document.documentElement.getAttribute("data-theme") || "dark";
    const btn = $("btnAcceptTheme");
    if (btn) btn.textContent = t === "light" ? "深色" : "浅色";
    const m = $("acceptModal");
    if (m) m.hidden = false;
  }

  function closeAcceptModal() {
    const m = $("acceptModal");
    if (m) m.hidden = true;
  }

  function renderCoachStep() {
    const step = COACH_STEPS[coachIndex] || COACH_STEPS[0];
    const title = $("coachTitle");
    const body = $("coachBody");
    const prev = $("btnCoachPrev");
    const next = $("btnCoachNext");
    const dots = $("coachStepDot");
    if (title) title.textContent = step.title;
    if (body) body.textContent = step.body;
    if (prev) prev.hidden = coachIndex <= 0;
    if (next)
      next.textContent =
        coachIndex >= COACH_STEPS.length - 1 ? "选择示教" : "下一步";
    if (dots) {
      dots.innerHTML = COACH_STEPS.map(function (_, i) {
        return '<i class="' + (i === coachIndex ? "is-on" : "") + '"></i>';
      }).join("");
    }
  }

  function openCoachModal() {
    coachIndex = 0;
    renderCoachStep();
    const m = $("coachModal");
    if (m) m.hidden = false;
  }

  function closeCoachModal(persist) {
    const m = $("coachModal");
    if (m) m.hidden = true;
    if (persist) {
      try {
        localStorage.setItem(COACH_KEY, "1");
      } catch (_) {}
    }
  }

  function maybeShowFirstRunCoach() {
    try {
      if (localStorage.getItem(COACH_KEY) === "1") return;
    } catch (_) {}
    openCoachModal();
  }

  function openHelpModal() {
    const m = $("helpModal");
    if (m) m.hidden = false;
  }

  function closeHelpModal() {
    const m = $("helpModal");
    if (m) m.hidden = true;
  }

  function layoutDemoHighlight() {
    const ring = $("demoRing");
    const annot = $("demoAnnot");
    if (!ring || !annot || !demoTour.active) return;
    const el = demoTour.target;
    const pad = 8;
    const r = el && el.getBoundingClientRect
      ? el.getBoundingClientRect()
      : { top: 80, left: 24, width: 280, height: 80, right: 304, bottom: 160 };
    const top = Math.max(8, r.top - pad);
    const left = Math.max(8, r.left - pad);
    const width = Math.max(40, Math.min(window.innerWidth - left - 8, r.width + pad * 2));
    const height = Math.max(36, Math.min(window.innerHeight - top - 8, r.height + pad * 2));
    ring.style.top = top + "px";
    ring.style.left = left + "px";
    ring.style.width = width + "px";
    ring.style.height = height + "px";
    const aw = annot.offsetWidth || 320;
    const ah = annot.offsetHeight || 180;
    let ax = r.right + 14;
    let ay = Math.max(12, r.top);
    if (ax + aw > window.innerWidth - 12) ax = Math.max(12, r.left - aw - 14);
    if (ay + ah > window.innerHeight - 12) ay = Math.max(12, window.innerHeight - ah - 12);
    annot.style.left = ax + "px";
    annot.style.top = ay + "px";
  }

  function showDemoStepUi(step, index, total) {
    const tour = $("demoTour");
    if (tour) tour.hidden = false;
    const kicker = $("demoAnnotKicker");
    const title = $("demoAnnotTitle");
    const body = $("demoAnnotBody");
    const next = $("btnDemoNext");
    if (kicker) kicker.textContent = "示教 " + (index + 1) + " / " + total;
    if (title) title.textContent = step.title;
    if (body) body.textContent = step.body;
    if (next) {
      next.disabled = !!step.busy;
      next.textContent = step.nextLabel || (index >= total - 1 ? "完成" : "下一步");
    }
    const el = step.selector ? document.querySelector(step.selector) : null;
    demoTour.target = el;
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    requestAnimationFrame(function () {
      layoutDemoHighlight();
      setTimeout(layoutDemoHighlight, 280);
    });
  }

  function endDemoTour(msg) {
    demoTour.active = false;
    const tour = $("demoTour");
    if (tour) tour.hidden = true;
    demoTour.target = null;
    if (demoTour.wait) {
      const w = demoTour.wait;
      demoTour.wait = null;
      w(false);
    }
    const btn = $("btnDemo");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "示教";
    }
    window.removeEventListener("resize", layoutDemoHighlight);
    if (msg) notify(msg, "ok", 2800);
  }

  function closeTourPicker() {
    const m = $("tourPickerModal");
    if (m) m.hidden = true;
  }

  function openTourPicker() {
    closeHelpModal();
    closeCoachModal(false);
    const list = $("tourPickerList");
    const tours =
      (global.ArmClientTours && ArmClientTours.list && ArmClientTours.list()) || [];
    if (list) {
      list.innerHTML = tours
        .map(function (t) {
          return (
            '<button type="button" class="tour-pick-card" data-tour-id="' +
            t.id +
            '" role="listitem">' +
            '<div class="tour-pick-top">' +
            '<span class="tour-pick-badge">' +
            (t.badge || "示教") +
            "</span>" +
            '<span class="tour-pick-mins">约 ' +
            (t.minutes || 2) +
            " 分钟</span>" +
            "</div>" +
            '<div class="tour-pick-title">' +
            t.title +
            "</div>" +
            '<p class="tour-pick-summary">' +
            (t.summary || "") +
            "</p>" +
            "</button>"
          );
        })
        .join("");
    }
    const m = $("tourPickerModal");
    if (m) m.hidden = false;
  }

  function waitDemoAdvance() {
    return new Promise(function (resolve) {
      demoTour.wait = resolve;
    });
  }

  function setTaskProgress(on, label, ratio) {
    const el = $("taskProgress");
    const lab = $("taskProgressLabel");
    const bar = $("taskProgressBar");
    if (lab && label) lab.textContent = label;
    if (el) el.hidden = !on;
    if (bar) {
      const pct =
        ratio == null || !isFinite(ratio)
          ? on
            ? 35
            : 0
          : Math.max(0, Math.min(100, Math.round(Number(ratio) * 100)));
      bar.style.width = pct + "%";
      bar.style.transition = "width 0.25s ease";
    }
  }

  function syncTargetDocsLinks(baseUrl) {
    const u = (baseUrl || "http://127.0.0.1:7050").replace(/\/$/, "") + "/docs";
    ["linkTargetDocs", "footerDocs"].forEach(function (id) {
      const a = $(id);
      if (a) a.href = u;
    });
  }

  function bindShell(hooks) {
    hooks = hooks || {};
    document.querySelectorAll(".workflow-step").forEach(function (el) {
      el.addEventListener("click", function () {
        focusWorkflowStep(el.getAttribute("data-step"));
      });
    });
    $("btnTheme") &&
      $("btnTheme").addEventListener("click", function () {
        const cur = document.documentElement.getAttribute("data-theme") || "dark";
        applyTheme(cur === "light" ? "dark" : "light");
      });
    $("btnAcceptTheme") &&
      $("btnAcceptTheme").addEventListener("click", function () {
        const cur = document.documentElement.getAttribute("data-theme") || "dark";
        applyTheme(cur === "light" ? "dark" : "light");
      });
    $("btnAccept") && $("btnAccept").addEventListener("click", openAcceptModal);
    document.querySelectorAll("[data-accept-close]").forEach(function (el) {
      el.addEventListener("click", closeAcceptModal);
    });
    $("acceptList") &&
      $("acceptList").addEventListener("change", function (ev) {
        const t = ev.target;
        if (!t || !t.getAttribute || !t.getAttribute("data-accept")) return;
        const st = loadAcceptState();
        st[t.getAttribute("data-accept")] = !!t.checked;
        saveAcceptState(st);
        renderAcceptList();
      });
    $("btnHelp") && $("btnHelp").addEventListener("click", openHelpModal);
    document.querySelectorAll("[data-help-close]").forEach(function (el) {
      el.addEventListener("click", closeHelpModal);
    });
    document.querySelectorAll("[data-coach-skip]").forEach(function (el) {
      el.addEventListener("click", function () {
        closeCoachModal(true);
      });
    });
    $("btnCoachPrev") &&
      $("btnCoachPrev").addEventListener("click", function () {
        if (coachIndex > 0) {
          coachIndex -= 1;
          renderCoachStep();
        }
      });
    $("btnCoachNext") &&
      $("btnCoachNext").addEventListener("click", function () {
        if (coachIndex >= COACH_STEPS.length - 1) {
          closeCoachModal(true);
          openTourPicker();
          return;
        }
        coachIndex += 1;
        renderCoachStep();
      });
    $("btnDemo") &&
      $("btnDemo").addEventListener("click", function () {
        if (demoTour.active) {
          endDemoTour("已结束示教");
          return;
        }
        openTourPicker();
      });
    $("btnHelpDemo") &&
      $("btnHelpDemo").addEventListener("click", function () {
        closeHelpModal();
        openTourPicker();
      });
    document.querySelectorAll("[data-tour-picker-close]").forEach(function (el) {
      el.addEventListener("click", closeTourPicker);
    });
    $("tourPickerList") &&
      $("tourPickerList").addEventListener("click", function (ev) {
        const btn =
          ev.target && ev.target.closest
            ? ev.target.closest("[data-tour-id]")
            : null;
        if (!btn) return;
        const id = btn.getAttribute("data-tour-id");
        if (hooks.runDemo) hooks.runDemo(id);
        else runGuidedDemo(hooks, id);
      });
    $("btnTourPickerQuick") &&
      $("btnTourPickerQuick").addEventListener("click", function () {
        if (hooks.runDemo) hooks.runDemo("quick_start");
        else runGuidedDemo(hooks, "quick_start");
      });
    $("btnDemoNext") &&
      $("btnDemoNext").addEventListener("click", function () {
        if (!demoTour.wait) return;
        const w = demoTour.wait;
        demoTour.wait = null;
        w(true);
      });
    $("btnDemoSkip") &&
      $("btnDemoSkip").addEventListener("click", function () {
        endDemoTour("已结束示教");
      });
    $("btnSkipPrepare") &&
      $("btnSkipPrepare").addEventListener("click", function () {
        setWorkflowSteps(
          { prepare: true },
          "④ 已跳过准备 · 点选接口单测，或运行全部单测"
        );
        markAccept("prepare", true);
        focusWorkflowStep("test");
        notify("已跳过准备工作区", "ok", 2000);
      });

    document.addEventListener("keydown", function (ev) {
      const demoOpen = demoTour.active;
      const helpOpen = $("helpModal") && !$("helpModal").hidden;
      const coachOpen = $("coachModal") && !$("coachModal").hidden;
      const acceptOpen = $("acceptModal") && !$("acceptModal").hidden;
      const historyOpen = $("historyModal") && !$("historyModal").hidden;
      if (ev.key === "Escape") {
        if (demoOpen) {
          endDemoTour("已结束示教");
          return;
        }
        const pickerOpen = $("tourPickerModal") && !$("tourPickerModal").hidden;
        if (pickerOpen) {
          closeTourPicker();
          return;
        }
        if (coachOpen) {
          closeCoachModal(true);
          return;
        }
        if (historyOpen) {
          if (window.ArmClientHistory && ArmClientHistory.close) {
            ArmClientHistory.close();
          } else {
            $("historyModal").hidden = true;
          }
          return;
        }
        if (acceptOpen) {
          closeAcceptModal();
          return;
        }
        if (helpOpen) {
          closeHelpModal();
          return;
        }
      }
      if (ev.key === "?" && !ev.ctrlKey && !ev.metaKey) {
        const tag = (ev.target && ev.target.tagName) || "";
        if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
        ev.preventDefault();
        openHelpModal();
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
        ev.preventDefault();
        if (hooks.runSelected) hooks.runSelected();
      }
      if ((ev.key === "l" || ev.key === "L") && !ev.ctrlKey && !ev.metaKey) {
        const tag = (ev.target && ev.target.tagName) || "";
        if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
        if (hooks.loadCases) hooks.loadCases();
      }
    });

    const p = loadPrefs();
    applyTheme(p.theme || document.documentElement.getAttribute("data-theme") || "dark");
    if (p.baseUrl && $("baseUrl")) $("baseUrl").value = p.baseUrl;
    if (p.profileId && $("profileId")) $("profileId").value = p.profileId;
    tickFooterClock();
    setInterval(tickFooterClock, 1000);
    refreshFooterMeta();
    setWorkflowSteps(
      {},
      "确认 Planner 地址 → 加载清单 → 功能组合验收（R1 / R5·R9 / R8）。"
    );
  }

  async function runGuidedDemo(api, tourId) {
    if (demoTour.active) {
      endDemoTour("已结束示教");
      return;
    }
    api = api || {};
    const id =
      tourId ||
      (global.ArmClientTours && ArmClientTours.defaultId) ||
      "quick_start";
    const meta =
      (global.ArmClientTours &&
        ArmClientTours.getMeta &&
        ArmClientTours.getMeta(id)) ||
      { title: id };
    const steps =
      (global.ArmClientTours &&
        ArmClientTours.build &&
        ArmClientTours.build(id, {
          loadCases: api.loadCases,
          runSelected: api.runSelected,
          selectOp: api.selectOp,
          setMidTab: api.setMidTab,
          openHelpModal: openHelpModal,
          closeHelpModal: closeHelpModal,
        })) ||
      [];
    if (!steps.length) {
      notify("示教目录未加载", "err");
      return;
    }

    closeTourPicker();
    closeHelpModal();
    closeCoachModal(true);
    const btn = $("btnDemo");
    if (btn) btn.textContent = "停止";
    demoTour.active = true;
    window.addEventListener("resize", layoutDemoHighlight);

    try {
      for (let i = 0; i < steps.length; i++) {
        if (!demoTour.active) return;
        const step = steps[i];
        if (step.wf) focusWorkflowStep(step.wf);
        showDemoStepUi(step, i, steps.length);
        if (step.run) {
          const next = $("btnDemoNext");
          if (next && step.busy) {
            next.disabled = true;
            next.textContent = step.nextLabel || "请稍候…";
          }
          await step.run();
          if (!demoTour.active) return;
          if (next) {
            next.disabled = false;
            next.textContent = i >= steps.length - 1 ? "完成" : "下一步";
          }
          showDemoStepUi(
            Object.assign({}, step, {
              busy: false,
              nextLabel: i >= steps.length - 1 ? "完成" : "下一步",
            }),
            i,
            steps.length
          );
        }
        const go = await waitDemoAdvance();
        if (!go) return;
      }
      endDemoTour("示教结束 · " + (meta.title || id));
    } catch (e) {
      endDemoTour("");
      notify(e.message || String(e), "err");
    } finally {
      if (demoTour.active) endDemoTour("");
    }
  }

  global.ArmClientUx = {
    notify: notify,
    setWorkflowSteps: setWorkflowSteps,
    focusWorkflowStep: focusWorkflowStep,
    applyTheme: applyTheme,
    savePrefs: savePrefs,
    loadPrefs: loadPrefs,
    markAccept: markAccept,
    setTaskProgress: setTaskProgress,
    syncTargetDocsLinks: syncTargetDocsLinks,
    bindShell: bindShell,
    maybeShowFirstRunCoach: maybeShowFirstRunCoach,
    runGuidedDemo: runGuidedDemo,
    openTourPicker: openTourPicker,
    closeTourPicker: closeTourPicker,
    workflowState: workflowState,
  };
})(window);
