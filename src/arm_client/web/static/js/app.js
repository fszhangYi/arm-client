(() => {
  const $ = (id) => document.getElementById(id);

  /** @type {Array<any>} */
  let cases = [];
  /** @type {Record<string, any>} */
  let resultsByOp = {};
  /** @type {string|null} */
  let selectedOp = null;
  /** @type {any} */
  let currentDraft = null;
  /** @type {any} */
  let liveOptions = {};
  let busy = false;
  /** @type {string|null} */
  let recipeId = null;
  let recipeHistoryRunId = null;
  /** Shared state across recipe steps (export commands, q, etc.). */
  let recipeCtx = {};
  /** @type {Record<string, {status:string, detail?:string}>} */
  let recipeStepStatus = {};
  /** @type {Record<string, {title:string, ok:boolean, payload:any, call?:any}>} */
  let recipeResults = {};
  /** User-edited step bodies: recipeId -> stepId -> object */
  let recipeParamsStore = {};
  /** recipeId -> stepId -> 'form'|'raw' */
  let recipeParamMode = {};
  /** recipeId -> stepId -> details open */
  let recipeParamOpen = {};
  /** @type {string|null} */
  let selectedRecipeStep = null;
  let recipeRunning = false;
  let midTab = "recipes";
  let robotConnected = false;
  let jointPollTimer = null;
  /** @type {number[]|null} */
  let lastLiveQ = null;
  let vizReady = false;
  let liveSyncBooted = false;

  const Recipes = window.ArmClientRecipes || null;
  const ArmViz = window.ArmViz || null;

  const formSync = new window.ArmClientFormSync({
    formHost: $("formPane"),
    editor: $("bodyEditor"),
    hint: $("bodySyncHint"),
    liveChoices: {},
  });

  function setReqTab(name) {
    document.querySelectorAll(".req-tabs .tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.reqTab === name);
    });
    $("formPane").classList.toggle("hidden", name !== "form");
    $("rawBodyPane").classList.toggle("hidden", name !== "raw");
  }

  function target() {
    return {
      base_url: $("baseUrl").value.trim(),
      profile_id: $("profileId").value,
      timeout_s: Number($("timeoutS").value) || 120,
    };
  }

  const Ux = window.ArmClientUx || null;

  function setHealth(kind, text) {
    const el = $("healthPill");
    el.className = `pill ${kind}`;
    const icon =
      kind === "ok"
        ? "/static/icons/health-ok.png"
        : kind === "fail"
          ? "/static/icons/cancel.png"
          : "/static/icons/health-warn.png";
    el.innerHTML = `<img class="icon" src="${icon}" alt="" /> <span id="healthText">${escapeHtml(
      text
    )}</span>`;
  }

  function toast(msg, kind) {
    if (Ux && Ux.notify && kind && kind !== "info") Ux.notify(msg, kind);
  }

  function wf(patch, hint) {
    if (Ux && Ux.setWorkflowSteps) Ux.setWorkflowSteps(patch, hint);
  }

  function persistTargetPrefs() {
    if (!Ux || !Ux.savePrefs) return;
    Ux.savePrefs({
      baseUrl: $("baseUrl").value.trim(),
      profileId: $("profileId").value,
      robotIp: robotIpValue(),
      midTab: midTab,
    });
    if (Ux.syncTargetDocsLinks) Ux.syncTargetDocsLinks($("baseUrl").value.trim());
  }

  function syncRecipeLiveWarn() {
    const warn = $("recipeLiveWarn");
    const live = $("recipeLive") && $("recipeLive").checked;
    if (warn) warn.hidden = !live;
    // Keep pull-run dry_run in sync with top-bar live checkbox.
    const recipe = currentRecipe();
    if (!recipe || !Recipes) return;
    const rid = ensureRecipeParamBucket();
    (recipe.steps || []).forEach(function (step) {
      if (step.kind !== "local") return;
      const stored = recipeParamsStore[rid][step.id];
      if (!stored || typeof stored !== "object") return;
      if (!Object.prototype.hasOwnProperty.call(stored, "dry_run")) return;
      stored.dry_run = !live;
      recipeParamsStore[rid][step.id] = stored;
    });
    // Soft refresh open param editors so dry_run checkbox updates.
    if (!recipeRunning) {
      const openDetails = document.querySelectorAll(".recipe-param-details[open]");
      if (openDetails.length) renderRecipePanel({ soft: true });
    }
  }

  function updateRecipeProgress() {
    const recipe = currentRecipe();
    const bar = $("recipeProgressBar");
    const text = $("recipeProgressText");
    if (!recipe) return;
    const steps = recipe.steps || [];
    const total = steps.length || 1;
    let passed = 0;
    let failed = 0;
    let running = 0;
    steps.forEach((s) => {
      const st = (recipeStepStatus[s.id] || {}).status;
      if (st === "passed") passed += 1;
      else if (st === "failed") failed += 1;
      else if (st === "running") running += 1;
    });
    const done = passed + failed;
    if (bar) bar.style.width = Math.round((done / total) * 100) + "%";
    if (text) {
      if (running) text.textContent = "执行中 " + (passed + 1) + "/" + total;
      else if (failed)
        text.textContent = "失败于 " + failed + " 步 · 已通过 " + passed + "/" + total;
      else if (passed === total) text.textContent = "全部通过 " + total + "/" + total;
      else if (passed) text.textContent = "进度 " + passed + "/" + total;
      else text.textContent = total + " 步 · 未开始";
    }
  }

  function setBusy(on) {
    busy = on;
    [
      "btnLoad",
      "btnPrepare",
      "btnRunAll",
      "btnTest",
      "btnFillDefault",
      "btnFillSchema",
      "btnRecipeRunAll",
      "btnRecipeReset",
      "recipeSelect",
      "recipeLive",
      "robotIp",
      "btnRobotConnect",
      "btnRobotDisconnect",
      "btnRobotArm",
      "btnRobotDisarm",
      "btnRobotEstop",
      "btnRobotEstopClear",
      "btnRobotSafetyApply",
    ].forEach((id) => {
      const el = $(id);
      if (el) el.disabled = on;
    });
    document.querySelectorAll(".case-row .btn.tiny").forEach((b) => {
      b.disabled = on;
    });
    document.querySelectorAll(".recipe-step .btn").forEach((b) => {
      b.disabled = on;
    });
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function updateSummary() {
    const keys = cases.map((c) => c.key);
    const tested = keys.filter((k) => resultsByOp[k]);
    const pass = tested.filter((k) => resultsByOp[k].status === "passed").length;
    const fail = tested.filter((k) => resultsByOp[k].status === "failed").length;
    $("mTotal").textContent = String(cases.length || "—");
    $("mTested").textContent = String(tested.length || "—");
    $("mPass").textContent = String(pass || "—");
    $("mPass").className = "v" + (pass ? " ok" : "");
    $("mFail").textContent = String(fail || "—");
    $("mFail").className = "v" + (fail ? " fail" : "");
  }

  function updateCtx(ctx) {
    if (!ctx) {
      $("ctxPill").textContent = "上下文 —";
      return;
    }
    const bits = [
      ctx.plan_ok ? "规划✓" : "规划·",
      ctx.session_id ? `会话 ${String(ctx.session_id).slice(0, 8)}` : "会话·",
      ctx.session_phase ? ctx.session_phase : null,
      ctx.dof != null ? `自由度=${ctx.dof}` : null,
    ].filter(Boolean);
    $("ctxPill").textContent = bits.join(" · ");
  }

  function statusLabel(st) {
    if (!st) return { cls: "idle", text: "—" };
    if (st === "running") return { cls: "run", text: "…" };
    if (st === "passed") return { cls: "ok", text: "通过" };
    if (st === "failed") return { cls: "fail", text: "失败" };
    if (st === "skipped") return { cls: "skip", text: "跳过" };
    return { cls: "idle", text: "—" };
  }

  function filteredCases() {
    const q = (($("apiFilter") && $("apiFilter").value) || "").trim().toLowerCase();
    const group = ($("apiGroupFilter") && $("apiGroupFilter").value) || "";
    const failOnly = $("apiFailOnly") && $("apiFailOnly").checked;
    return cases.filter((c) => {
      if (group && c.group !== group) return false;
      if (failOnly) {
        const st = resultsByOp[c.key] && resultsByOp[c.key].status;
        if (st !== "failed") return false;
      }
      if (!q) return true;
      const hay = [c.method, c.path_template, c.summary, c.title, c.key]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function refreshGroupFilter() {
    const sel = $("apiGroupFilter");
    if (!sel) return;
    const cur = sel.value;
    const groups = [];
    cases.forEach((c) => {
      if (c.group && groups.indexOf(c.group) < 0) groups.push(c.group);
    });
    sel.innerHTML =
      '<option value="">全部分组</option>' +
      groups.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join("");
    if (cur && groups.indexOf(cur) >= 0) sel.value = cur;
  }

  function renderCases() {
    const host = $("caseList");
    host.innerHTML = "";
    if (!cases.length) {
      host.innerHTML = `<div class="empty-state"><div class="empty-title">尚无接口清单</div><p class="empty-desc">左侧确认服务地址后点「加载清单」。</p></div>`;
      updateSummary();
      return;
    }
    const list = filteredCases();
    if (!list.length) {
      host.innerHTML = `<div class="empty-state"><div class="empty-title">无匹配接口</div><p class="empty-desc">调整搜索词、分组或取消「仅失败」。</p></div>`;
      updateSummary();
      return;
    }
    let lastGroup = null;
    for (const c of list) {
      if (c.group !== lastGroup) {
        lastGroup = c.group;
        const g = document.createElement("div");
        g.className = "case-group";
        g.textContent = c.group;
        host.appendChild(g);
      }
      const row = document.createElement("div");
      row.className =
        "case-row" +
        (c.key === selectedOp ? " active" : "") +
        (c.destructive ? " destructive" : "");
      const st = statusLabel(resultsByOp[c.key] && resultsByOp[c.key].status);
      const method = (c.method || "").toLowerCase();
      const title = c.summary || c.title || "";
      const tip = [title, c.description].filter(Boolean).join("\n\n");
      row.title = tip;
      row.innerHTML = `
        <div class="method ${escapeHtml(method)}">${escapeHtml(c.method)}</div>
        <div class="path">
          ${escapeHtml(c.path_template)}
          <span class="sub">${escapeHtml(title)}</span>
        </div>
        <div class="status ${st.cls}">${st.text}</div>
        <button class="btn tiny primary" type="button">单测</button>
      `;
      row.addEventListener("click", (ev) => {
        if (ev.target.closest("button")) return;
        selectCase(c.key);
      });
      row.querySelector("button").addEventListener("click", (ev) => {
        ev.stopPropagation();
        selectCase(c.key).then(() => runSelected());
      });
      host.appendChild(row);
    }
    updateSummary();
  }

  function schemaPropList(schema) {
    if (!schema || typeof schema !== "object") return [];
    let props = schema.properties;
    let required = schema.required || [];
    if (!props && schema["x-form-properties"]) {
      props = schema["x-form-properties"];
      required = schema["x-form-required"] || required;
    }
    if (!props && (schema.anyOf || schema.oneOf)) {
      for (const branch of schema.anyOf || schema.oneOf) {
        if (branch && branch.properties) {
          props = branch.properties;
          required = branch.required || required;
          break;
        }
      }
    }
    if (!props) return [];
    const req = new Set(required || []);
    return Object.entries(props).map(([name, ps]) => {
      const choices = (ps && ps["x-choices"]) || [];
      return {
        name,
        required: req.has(name),
        type: (ps && (ps.type || (ps.properties ? "object" : ""))) || "",
        description: (ps && ps.description) || "",
        choices,
      };
    });
  }

  function showDocs(c) {
    const details = $("docDetails");
    const body = $("docDetailBody");
    if (!c) {
      $("docTitle").textContent = "尚未选择接口";
      $("docTitle").className = "doc-title muted";
      $("docBrief").textContent =
        "先「加载清单」，再在中间列表点选；每个接口有简要说明，可展开详细字段。";
      $("docBrief").className = "doc-brief muted";
      details.classList.add("hidden");
      details.open = false;
      body.innerHTML = "";
      return;
    }

    $("docTitle").className = "doc-title";
    $("docTitle").textContent = `${c.method} ${c.path_template}`;
    const brief = c.summary || c.title || "（无简要说明）";
    $("docBrief").textContent = brief;
    $("docBrief").className = "doc-brief";

    const docs = c.docs || {};
    const blocks = [];

    if (c.description) {
      blocks.push(
        `<div class="blk"><div class="blk-h">接口说明</div><p class="blk-p">${escapeHtml(
          c.description
        )}</p></div>`
      );
    }

    const tags = c.tags || docs.tags || [];
    if (tags.length) {
      blocks.push(
        `<div class="blk"><div class="blk-h">分组</div>${tags
          .map((t) => `<span class="tag">${escapeHtml(t)}</span>`)
          .join("")}</div>`
      );
    }

    if ((docs.path_params || []).length) {
      blocks.push(
        `<div class="blk"><div class="blk-h">Path 参数</div><ul>${docs.path_params
          .map((p) => `<li><code>{${escapeHtml(p)}}</code></li>`)
          .join("")}</ul></div>`
      );
    }

    if ((docs.query_params || []).length) {
      blocks.push(
        `<div class="blk"><div class="blk-h">Query 参数</div><ul>${docs.query_params
          .map((q) => {
            const star = q.required ? "*" : "";
            const desc = q.description ? ` — ${escapeHtml(q.description)}` : "";
            return `<li><code>${escapeHtml(q.name)}${star}</code>${desc}</li>`;
          })
          .join("")}</ul></div>`
      );
    }

    const fields = schemaPropList(docs.request_schema);
    if (fields.length) {
      blocks.push(
        `<div class="blk"><div class="blk-h">请求字段</div><ul>${fields
          .map((f) => {
            const star = f.required ? "*" : "";
            const type = f.type ? ` <span class="muted">(${escapeHtml(f.type)})</span>` : "";
            const desc = f.description ? ` — ${escapeHtml(f.description)}` : "";
            const ch =
              f.choices && f.choices.length
                ? `<div class="fdesc">可选：${f.choices
                    .map((x) => `<code>${escapeHtml(x)}</code>`)
                    .join(" ")}</div>`
                : "";
            return `<li><code>${escapeHtml(f.name)}${star}</code>${type}${desc}${ch}</li>`;
          })
          .join("")}</ul></div>`
      );
    } else if (docs.request_required) {
      blocks.push(
        `<div class="blk"><div class="blk-h">请求体</div><p class="blk-p">需要 JSON body（见表单 / Raw）。</p></div>`
      );
    }

    if ((c.prereqs || []).length) {
      blocks.push(
        `<div class="blk"><div class="blk-h">自动前置</div><p class="blk-p"><code>${escapeHtml(
          c.prereqs.join(" → ")
        )}</code></p></div>`
      );
    }

    if (c.stream) {
      blocks.push(
        `<div class="blk"><div class="blk-h">流式</div><p class="blk-p">该接口为 SSE/流式响应，单测只读取首包。</p></div>`
      );
    }

    if (c.destructive) {
      blocks.push(
        `<div class="blk"><div class="blk-h">注意</div><p class="blk-p warn">破坏性接口：会关闭 arm 服务，需勾选「允许 shutdown」。</p></div>`
      );
    }

    if (docs.operation_id) {
      blocks.push(
        `<div class="blk"><div class="blk-h">operationId</div><p class="blk-p"><code>${escapeHtml(
          docs.operation_id
        )}</code></p></div>`
      );
    }

    details.classList.remove("hidden");
    body.innerHTML = blocks.length
      ? blocks.join("")
      : `<div class="blk"><p class="blk-p">暂无更多详细说明。</p></div>`;
    // keep collapsed by default when switching APIs
    details.open = false;
  }

  function pathParamChoices(name) {
    if (name === "profile_id" || name === "id") {
      const ids = (liveOptions && liveOptions.profiles) || [];
      return ids.map(String);
    }
    if (name === "session_id" && liveOptions && liveOptions.session_id) {
      return [String(liveOptions.session_id)];
    }
    return [];
  }

  function renderPathParams(names, values) {
    const host = $("pathParamsHost");
    host.innerHTML = "";
    if (!names || !names.length) {
      host.classList.add("hidden");
      return;
    }
    host.classList.remove("hidden");
    for (const name of names) {
      const lab = document.createElement("label");
      lab.textContent = `{${name}}`;
      const cur = values && values[name] != null ? String(values[name]) : "";
      const choices = pathParamChoices(name);
      if (choices.length) {
        const sel = document.createElement("select");
        sel.dataset.pathParam = name;
        const empty = document.createElement("option");
        empty.value = "";
        empty.textContent = "（选择）";
        sel.appendChild(empty);
        const all = [...choices];
        if (cur && !all.includes(cur)) all.unshift(cur);
        all.forEach((c) => {
          const o = document.createElement("option");
          o.value = c;
          o.textContent = c;
          sel.appendChild(o);
        });
        sel.value = cur || "";
        host.appendChild(lab);
        host.appendChild(sel);
        continue;
      }
      const inp = document.createElement("input");
      inp.dataset.pathParam = name;
      inp.value = cur;
      inp.spellcheck = false;
      host.appendChild(lab);
      host.appendChild(inp);
    }
  }

  function profileMetaList() {
    const meta = (liveOptions && liveOptions.profile_meta) || [];
    if (meta.length) return meta;
    const ids = (liveOptions && liveOptions.profiles) || [];
    const fallback = ids.length
      ? ids.map(String)
      : ["demo_6r", "elite_cs66", "elite_ec616"];
    return fallback.map((id) => ({
      id: String(id),
      label: String(id),
      builtin:
        id === "demo_6r" || id === "elite_cs66" || id === "elite_ec616",
      adapter_id: null,
      robot_ip: null,
      primary_port: null,
    }));
  }

  function updateProfileAdapterHint() {
    const hint = $("profileAdapterHint");
    const sel = $("profileId");
    if (!hint || !sel) return;
    const meta = profileMetaList().find((p) => p.id === sel.value);
    if (!meta || !meta.adapter_id) {
      hint.hidden = true;
      hint.textContent = "";
      return;
    }
    hint.hidden = false;
    if (meta.robot_ip) {
      const port =
        meta.primary_port != null && meta.primary_port !== ""
          ? ":" + meta.primary_port
          : "";
      hint.textContent =
        "执行方言：" + meta.adapter_id + " · 已配置 IP " + meta.robot_ip + port;
    } else {
      hint.textContent =
        "执行方言：" +
        meta.adapter_id +
        " · 未绑定 IP（真机前在「功能组合」填写控箱地址）";
    }
  }

  function syncProfileSelect(preferred) {
    const sel = $("profileId");
    if (!sel) return;
    const meta = profileMetaList();
    const keep = preferred || sel.value || "elite_ec616";
    const builtins = meta.filter((p) => !!p.builtin);
    const users = meta.filter((p) => !p.builtin);
    const ids = meta.map((p) => p.id);
    const ensureBuiltin = (id) => {
      if (!meta.some((p) => p.id === id) && !builtins.some((p) => p.id === id)) {
        builtins.push({ id: id, label: id, builtin: true });
      }
    };
    ensureBuiltin("demo_6r");
    ensureBuiltin("elite_cs66");
    ensureBuiltin("elite_ec616");
    sel.innerHTML = "";
    function fillGroup(label, list) {
      if (!list.length) return;
      const g = document.createElement("optgroup");
      g.label = label;
      list.forEach((p) => {
        const o = document.createElement("option");
        o.value = p.id;
        const tag = p.adapter_id ? " · " + p.adapter_id : "";
        o.textContent = (p.label || p.id) + tag;
        g.appendChild(o);
      });
      sel.appendChild(g);
    }
    fillGroup("内置构型", builtins);
    fillGroup("用户构型", users);
    const allIds = Array.from(sel.querySelectorAll("option")).map((o) => o.value);
    sel.value = allIds.includes(keep) ? keep : allIds[0] || "demo_6r";
    updateProfileAdapterHint();
  }

  function renderQueryParams(qdocs, values) {
    const host = $("queryParamsHost");
    host.innerHTML = "";
    if (!qdocs || !qdocs.length) {
      host.classList.add("hidden");
      return;
    }
    host.classList.remove("hidden");
    for (const q of qdocs) {
      const lab = document.createElement("label");
      lab.textContent = q.name + (q.required ? "*" : "");
      lab.title = q.description || "";
      const schema = q.schema || {};
      const qType = schema.type || "";
      const v =
        values && values[q.name] != null
          ? values[q.name]
          : schema.default != null
            ? schema.default
            : "";
      if (qType === "boolean") {
        const sel = document.createElement("select");
        sel.dataset.queryParam = q.name;
        [
          ["", "（默认）"],
          ["true", "true"],
          ["false", "false"],
        ].forEach(([val, text]) => {
          const o = document.createElement("option");
          o.value = val;
          o.textContent = text;
          sel.appendChild(o);
        });
        if (v === true || v === "true") sel.value = "true";
        else if (v === false || v === "false") sel.value = "false";
        else sel.value = "";
        host.appendChild(lab);
        host.appendChild(sel);
        continue;
      }
      const inp = document.createElement("input");
      inp.dataset.queryParam = q.name;
      inp.value = v === "" || v == null ? "" : String(v);
      inp.spellcheck = false;
      host.appendChild(lab);
      host.appendChild(inp);
    }
  }

  function collectPathParams() {
    const out = {};
    $("pathParamsHost")
      .querySelectorAll("[data-path-param]")
      .forEach((el) => {
        if (el.value !== "") out[el.dataset.pathParam] = el.value;
      });
    return out;
  }

  function collectQueryParams() {
    const out = {};
    $("queryParamsHost")
      .querySelectorAll("[data-query-param]")
      .forEach((el) => {
        if (el.value !== "") out[el.dataset.queryParam] = el.value;
      });
    return Object.keys(out).length ? out : null;
  }

  function setBodyText(obj, schema) {
    const c = cases.find((x) => x.key === selectedOp);
    const sch =
      schema ||
      (currentDraft && currentDraft.docs && currentDraft.docs.request_schema) ||
      (c && c.docs && c.docs.request_schema) ||
      null;
    const body =
      obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
    const fc = {
      ...((liveOptions && liveOptions.field_choices) || {}),
    };
    if (liveOptions && liveOptions.dof != null) fc._dof = [String(liveOptions.dof)];
    if (currentDraft && currentDraft.live_options && currentDraft.live_options.dof != null)
      fc._dof = [String(currentDraft.live_options.dof)];
    formSync.setLiveChoices(fc);
    formSync.setSchemaAndBody(sch, body);
  }

  function caseExpectsBody(c, draft) {
    if (draft && typeof draft.expects_body === "boolean") return draft.expects_body;
    const docs = (draft && draft.docs) || (c && c.docs) || {};
    if (docs.request_schema && (docs.request_schema.properties || docs.request_schema["x-form-properties"]))
      return true;
    if (docs.request_required) return true;
    const method = (c && c.method) || "";
    return ["PUT", "PATCH"].includes(method);
  }

  async function selectCase(op) {
    selectedOp = op;
    const c = cases.find((x) => x.key === op);
    renderCases();
    showDocs(c);
    $("reqBox").classList.remove("hidden");
    setReqTab("form");

    try {
      const r = await fetch("/api/cases/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...target(), op }),
      });
      const draft = await r.json();
      currentDraft = draft;
      if (draft.live_options) {
        liveOptions = { ...(liveOptions || {}), ...draft.live_options };
      }
      const docs = draft.docs || (c && c.docs) || {};
      const needsBody = caseExpectsBody(c, draft);
      $("bodySection").classList.toggle("hidden", !needsBody);
      renderPathParams(docs.path_params || [], draft.path_params || {});
      renderQueryParams(docs.query_params || [], draft.params || {});
      if (needsBody) {
        const body =
          draft.body !== undefined && draft.body !== null
            ? draft.body
            : c.schema_example || {};
        setBodyText(body, docs.request_schema);
      } else {
        $("bodyEditor").value = "";
        $("formPane").innerHTML =
          '<div class="muted">该接口无请求 Body，直接点 Test。</div>';
      }
    } catch (err) {
      currentDraft = null;
      const needsBody = caseExpectsBody(c, null);
      $("bodySection").classList.toggle("hidden", !needsBody);
      if (needsBody) setBodyText(c && c.schema_example, c && c.docs && c.docs.request_schema);
      $("rawPane").textContent = String(err);
    }

    if (resultsByOp[op]) showResult(op, resultsByOp[op]);
    else {
      $("vizPane").innerHTML = `<div class="muted">尚未测试。可编辑参数后点 Test。</div>`;
      $("rawPane").textContent = "尚无结果。";
    }
  }

  function parseBodyEditor() {
    // prefer formSync body if raw parses; else fail
    const raw = $("bodyEditor").value.trim();
    if (!raw) return { ok: true, value: {} };
    try {
      const value = JSON.parse(raw);
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return { ok: false, error: "Body 需为 JSON object" };
      }
      return { ok: true, value };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  function chip(text, cls) {
    return `<span class="viz-chip ${cls || ""}">${escapeHtml(text)}</span>`;
  }

  function typeClass(v) {
    if (v === null) return "x";
    if (typeof v === "string") return "s";
    if (typeof v === "number") return "n";
    if (typeof v === "boolean") return "b";
    return "x";
  }

  function renderTree(value, key, depth) {
    depth = depth || 0;
    if (value !== null && typeof value === "object") {
      const isArr = Array.isArray(value);
      const keys = isArr
        ? value.slice(0, 40).map((_, i) => i)
        : Object.keys(value).slice(0, 80);
      const more = isArr
        ? value.length > 40
          ? value.length - 40
          : 0
        : Object.keys(value).length > 80
          ? Object.keys(value).length - 80
          : 0;
      const label = key != null ? `<span class="k">${escapeHtml(String(key))}</span>: ` : "";
      const open = depth < 2 ? " open" : "";
      let html = `<details${open}><summary>${label}${
        isArr ? `Array(${value.length})` : `Object(${Object.keys(value).length})`
      }</summary><div class="json-tree">`;
      for (const k of keys) {
        html += renderTree(isArr ? value[k] : value[k], isArr ? k : k, depth + 1);
      }
      if (more) html += `<div class="x">… +${more} more</div>`;
      html += `</div></details>`;
      return html;
    }
    const k =
      key != null ? `<span class="k">${escapeHtml(String(key))}</span>: ` : "";
    let shown = value;
    if (typeof value === "string" && value.length > 200) {
      shown = value.slice(0, 200) + "…";
    }
    return `<div>${k}<span class="${typeClass(value)}">${escapeHtml(
      JSON.stringify(shown)
    )}</span></div>`;
  }

  function tableFromArray(arr, title) {
    if (!Array.isArray(arr) || !arr.length) return "";
    const rows = arr.slice(0, 12);
    const cols = [];
    for (const row of rows) {
      if (row && typeof row === "object" && !Array.isArray(row)) {
        for (const k of Object.keys(row)) {
          if (!cols.includes(k)) cols.push(k);
        }
      }
    }
    if (!cols.length) return "";
    const useCols = cols.slice(0, 8);
    let html = `<div class="subhead">${escapeHtml(title)}（前 ${rows.length}/${arr.length}）</div>`;
    html += `<table class="viz-table"><thead><tr>${useCols
      .map((c) => `<th>${escapeHtml(c)}</th>`)
      .join("")}</tr></thead><tbody>`;
    for (const row of rows) {
      html += "<tr>";
      for (const c of useCols) {
        let cell = row[c];
        if (cell != null && typeof cell === "object") cell = JSON.stringify(cell);
        html += `<td title="${escapeHtml(String(cell ?? ""))}">${escapeHtml(
          String(cell ?? "")
        )}</td>`;
      }
      html += "</tr>";
    }
    html += "</tbody></table>";
    return html;
  }

  function isG2InjectPayload(payload) {
    return !!(
      payload &&
      typeof payload === "object" &&
      payload.materials &&
      typeof payload.materials === "object" &&
      (payload.materials.scenario_id ||
        payload.primary_expect != null ||
        payload.scenario)
    );
  }

  function isG3GatePayload(payload) {
    return !!(
      payload &&
      typeof payload === "object" &&
      (payload.module_id === "G3" ||
        (payload.report &&
          payload.report.gate &&
          (payload.report.require_executable != null ||
            payload.report.fault_taxonomy)))
    );
  }

  function isG4BenchPayload(payload) {
    return !!(
      payload &&
      typeof payload === "object" &&
      (payload.module_id === "G4" ||
        (payload.report &&
          Array.isArray(payload.report.trials) &&
          payload.report.summary &&
          payload.report.thresholds))
    );
  }

  function formatBodyFailDetail(rj, step) {
    if (!rj || typeof rj !== "object") return "";
    const rep = rj.report && typeof rj.report === "object" ? rj.report : {};
    const fd =
      rj.failure_detail ||
      rep.failure_detail ||
      null;
    const parts = [];
    const stepTag =
      step && step.id === "g11_identify"
        ? "⑤ 本地辨识"
        : step && step.id === "g11_analyze"
          ? "⑥ G11 交卷"
          : step && step.title
            ? String(step.title)
            : "";
    if (stepTag) parts.push(stepTag + "未通过");
    if (rep.gate) parts.push("gate=" + rep.gate);
    const msg =
      (fd && fd.message) ||
      rj.message ||
      rep.ui_blurb ||
      (Array.isArray(rj.gate_reasons) && rj.gate_reasons.length
        ? rj.gate_reasons.join("；")
        : "") ||
      (Array.isArray(rep.gate_reasons) && rep.gate_reasons.length
        ? rep.gate_reasons.join("；")
        : "");
    if (msg) parts.push(msg);
    const joints =
      (Array.isArray(rj.gate_joint_details) && rj.gate_joint_details) ||
      (Array.isArray(rep.gate_joint_details) && rep.gate_joint_details) ||
      (fd && Array.isArray(fd.joint_details) && fd.joint_details) ||
      [];
    if (joints.length) parts.push(joints.slice(0, 6).join(" | "));
    const hints =
      (Array.isArray(rj.gate_hints) && rj.gate_hints) ||
      (Array.isArray(rep.gate_hints) && rep.gate_hints) ||
      (fd && Array.isArray(fd.hints) && fd.hints) ||
      [];
    if (hints.length) parts.push("建议：" + hints.slice(0, 2).join("；"));
    // Prefer long composed text; fall back empty so caller can use other fields.
    const out = parts.filter(Boolean).join(" · ");
    if (out && out.length > 12) return out;
    if (rj.message && String(rj.message).length > String(rj.error || "").length) {
      return String(rj.message);
    }
    return "";
  }

  function isG11DynamicsPayload(payload) {
    if (!payload || typeof payload !== "object") return false;
    if (payload.module_id === "G11") return true;
    var rep = payload.report;
    if (rep && (rep.identification || rep.residual_rms || rep.params)) return true;
    if (payload.params && payload.params.joints) return true;
    if (payload.residual_rms && payload.residual_rms.per_joint) return true;
    if (Array.isArray(payload.samples) && payload.samples.length && payload.source)
      return true;
    var dyn = payload.dynamics;
    if (
      dyn &&
      Array.isArray(dyn.samples) &&
      dyn.samples.length &&
      (dyn.excitation || dyn.source)
    )
      return true;
    return false;
  }

  function visualizeG11Dynamics(payload, call) {
    const dynBag =
      payload && payload.dynamics && typeof payload.dynamics === "object"
        ? payload.dynamics
        : null;
    const view = dynBag
      ? Object.assign({}, dynBag, {
          ok: payload.ok !== false && dynBag.ok !== false,
        })
      : payload;
    const rep = (view && view.report) || (payload && payload.report) || {};
    const ident = rep.identification || view;
    const params = ident.params || view.params || {};
    const joints = Array.isArray(params.joints) ? params.joints : [];
    const residual =
      ident.residual_rms || rep.residual_rms || view.residual_rms || {};
    const gate = String(
      rep.gate ||
        (ident.ok === false ? "FAIL" : view.ok === false ? "FAIL" : "")
    );
    const nSamples =
      ident.n_samples ||
      view.n_samples ||
      (view.samples && view.samples.length) ||
      (payload.samples && payload.samples.length);
    let html = "";
    const failDetail =
      view.failure_detail ||
      payload.failure_detail ||
      rep.failure_detail ||
      null;
    const failMsg =
      (failDetail && failDetail.message) ||
      view.message ||
      payload.message ||
      rep.ui_blurb ||
      view.error ||
      payload.error ||
      ident.error ||
      "";
    if (gate) {
      html += `<div class="r1-verdict ${gate === "PASS" ? "ok" : gate === "WARN" ? "" : gate === "FAIL" ? "fail" : ""}">`;
      html += `<div class="r1-verdict-title">G11 动力学 ${escapeHtml(gate || "—")}</div>`;
      html += `<div class="r1-verdict-sub">${escapeHtml(String(failMsg))}</div></div>`;
    } else if (view.ok === false || payload.ok === false) {
      html += `<div class="r1-verdict fail">`;
      html += `<div class="r1-verdict-title">G11 辨识未通过</div>`;
      html += `<div class="r1-verdict-sub">${escapeHtml(
        String(failMsg || "质量门禁未通过")
      )}</div></div>`;
    } else if (dynBag && nSamples) {
      html += `<div class="r1-verdict ok">`;
      html += `<div class="r1-verdict-title">G11 执行采数</div>`;
      html += `<div class="r1-verdict-sub">${escapeHtml(
        String(view.excitation || "ec616_tt_pull") + " · n=" + nSamples
      )}</div></div>`;
    }
    const chips = [];
    if (call) chips.push(chip(`${call.method || "POST"} G11`));
    const src = view.source || payload.source;
    if (src) chips.push(chip(`source=${src}`, src === "dry_run" ? "" : "ok"));
    if (view.excitation) chips.push(chip(String(view.excitation)));
    if (ident.method || view.method || payload.method)
      chips.push(
        chip(String(ident.method || view.method || payload.method).toUpperCase())
      );
    if (nSamples != null) chips.push(chip(`n=${nSamples}`));
    if (residual.overall != null)
      chips.push(
        chip(`RMS ${Number(residual.overall).toFixed(3)} Nm`),
        residual.overall < 0.5 ? "ok" : ""
      );
    const tauU = view.tau_unit || payload.tau_unit;
    if (tauU) chips.push(chip(`tau_unit=${tauU}`));
    const quality =
      ident.quality ||
      rep.quality ||
      view.quality ||
      payload.quality ||
      null;
    if (quality) {
      chips.push(
        chip(
          `可辨 ${quality.n_identifiable != null ? quality.n_identifiable : "?"}/${
            ident.n_joints != null ? ident.n_joints : joints.length || "?"
          }`,
          quality.n_physics_fail || quality.n_unidentifiable ? "fail" : "ok"
        )
      );
      if (quality.n_physics_fail)
        chips.push(chip(`物理失败 ${quality.n_physics_fail}`, "fail"));
      if (quality.n_unidentifiable)
        chips.push(chip(`不可辨 ${quality.n_unidentifiable}`, "fail"));
      if (quality.n_weak_excitation)
        chips.push(chip(`弱激励 ${quality.n_weak_excitation}`, "warn"));
    }
    html += `<div class="viz-chips">${chips.join("")}</div>`;
    const gateReasons =
      (failDetail && failDetail.reasons) ||
      view.gate_reasons ||
      payload.gate_reasons ||
      rep.gate_reasons ||
      [];
    const gateJoints =
      (failDetail && failDetail.joint_details) ||
      view.gate_joint_details ||
      payload.gate_joint_details ||
      rep.gate_joint_details ||
      [];
    const gateHints =
      (failDetail && failDetail.hints) ||
      view.gate_hints ||
      payload.gate_hints ||
      rep.gate_hints ||
      [];
    if (
      (view.ok === false || payload.ok === false || gate === "FAIL" || gate === "WARN") &&
      (gateReasons.length || gateJoints.length || gateHints.length)
    ) {
      html += `<div class="r1-verdict-sub" style="margin:8px 0 4px;white-space:pre-wrap">`;
      if (gateReasons.length) {
        html +=
          `<div><strong>失败原因</strong></div><ul style="margin:4px 0 8px 18px">` +
          gateReasons
            .map(function (r) {
              return `<li>${escapeHtml(String(r))}</li>`;
            })
            .join("") +
          `</ul>`;
      }
      if (gateJoints.length) {
        html +=
          `<div><strong>逐轴明细</strong></div><ul style="margin:4px 0 8px 18px">` +
          gateJoints
            .map(function (r) {
              return `<li>${escapeHtml(String(r))}</li>`;
            })
            .join("") +
          `</ul>`;
      }
      if (gateHints.length) {
        html +=
          `<div><strong>建议</strong></div><ul style="margin:4px 0 8px 18px">` +
          gateHints
            .map(function (r) {
              return `<li>${escapeHtml(String(r))}</li>`;
            })
            .join("") +
          `</ul>`;
      }
      html += `</div>`;
    }
    const excitation =
      ident.excitation || rep.excitation || view.excitation || payload.excitation || [];
    const physics =
      ident.physics || rep.physics || view.physics || payload.physics || [];
    const excByJ = {};
    (Array.isArray(excitation) ? excitation : []).forEach(function (e) {
      if (e && e.joint != null) excByJ[e.joint] = e;
    });
    const phyByJ = {};
    (Array.isArray(physics) ? physics : []).forEach(function (p) {
      if (p && p.joint != null) phyByJ[p.joint] = p;
    });
    if (joints.length) {
      html += tableFromArray(
        joints.map(function (j) {
          const jj = j.joint;
          const ex = excByJ[jj] || {};
          const ph = phyByJ[jj] || {};
          const cond =
            ex.cond_inf || ex.cond == null
              ? "inf"
              : Number(ex.cond).toExponential(1);
          return {
            j: jj,
            I: j.I != null ? Number(j.I).toFixed(4) : "",
            b: j.b != null ? Number(j.b).toFixed(4) : "",
            f: j.f != null ? Number(j.f).toFixed(4) : "",
            g_sin: j.g_sin != null ? Number(j.g_sin).toFixed(3) : "",
            g_cos: j.g_cos != null ? Number(j.g_cos).toFixed(3) : "",
            ok: j.identifiable === false || ph.ok === false ? "否" : ex.status === "ok" ? "是" : ex.status || "",
            std_qd: ex.std_qd != null ? Number(ex.std_qd).toFixed(3) : "",
            std_qdd: ex.std_qdd != null ? Number(ex.std_qdd).toFixed(3) : "",
            cond: cond,
          };
        }),
        "g11_joint_params"
      );
    }
    if (Array.isArray(residual.per_joint) && residual.per_joint.length) {
      html += `<div class="subhead">残差 RMS (Nm)</div><div class="viz-chips">${residual.per_joint
        .map(function (r, i) {
          return chip(`J${i}=${Number(r).toFixed(3)}`);
        })
        .join("")}</div>`;
    }
    const warns =
      ident.warnings ||
      rep.warnings ||
      view.warnings ||
      payload.warnings ||
      [];
    if (Array.isArray(warns) && warns.length) {
      html += `<div class="subhead">质量告警</div><ul class="viz-list">${warns
        .slice(0, 12)
        .map(function (w) {
          return `<li>${escapeHtml(String(w))}</li>`;
        })
        .join("")}</ul>`;
    }
    html += `<details class="r1-raw-details"><summary class="json-summary-row"><span>完整结构树</span> <button type="button" class="btn ghost compact json-copy-btn" data-copy-json="rawPane" title="复制原始 JSON">复制</button></summary><div class="json-tree">${renderTree(
      payload
    )}</div></details>`;
    return html;
  }

  function isG5CalibPayload(payload) {
    return !!(
      payload &&
      typeof payload === "object" &&
      (payload.module_id === "G5" ||
        (payload.report &&
          Array.isArray(payload.report.points) &&
          payload.report.summary &&
          (payload.report.gate || payload.report.acceptance_hint)))
    );
  }

  function visualizeG5Calib(payload, call) {
    const rep = payload.report || {};
    const sum = rep.summary || {};
    const gate = String(
      rep.gate || (payload.ok ? "PASS" : rep.incomplete ? "INCOMPLETE" : "FAIL")
    );
    const passGate = gate === "PASS";
    let html = "";
    html += `<div class="r1-verdict ${
      passGate ? "ok" : gate === "INCOMPLETE" ? "" : "fail"
    }">`;
    html += `<div class="r1-verdict-title">G5 残差 ${escapeHtml(gate)}</div>`;
    html += `<div class="r1-verdict-sub">${escapeHtml(
      String(rep.ui_blurb || payload.error || "")
    )}</div>`;
    html += `</div>`;
    const chips = [];
    if (call) chips.push(chip(`${call.method || "POST"} G5/analyze`));
    chips.push(
      chip(`gate=${gate}`, passGate ? "ok" : gate === "INCOMPLETE" ? "" : "fail")
    );
    if (sum.n_ok != null)
      chips.push(chip(`points=${sum.n_ok}/${sum.n_points}`));
    if (sum.max_pos_err_mm != null)
      chips.push(chip(`max=${Number(sum.max_pos_err_mm).toFixed(2)}mm`));
    if (sum.pos_err_m_max != null)
      chips.push(chip(`tol=${(Number(sum.pos_err_m_max) * 1000).toFixed(1)}mm`));
    if (rep.label) chips.push(chip(String(rep.label)));
    if (rep.measured_source) chips.push(chip(`src=${rep.measured_source}`));
    html += `<div class="viz-chips">${chips.join("")}</div>`;

    const tcpInfo = rep.tcp || (rep.summary && rep.summary.tcp_enabled != null
      ? { enabled: rep.summary.tcp_enabled }
      : null);
    if (tcpInfo) {
      const pose = tcpInfo.pose || {};
      html += `<div class="subhead">TCP</div><div class="viz-chips">`;
      html += chip(
        `enabled=${!!tcpInfo.enabled}`,
        tcpInfo.enabled ? "ok" : ""
      );
      if (tcpInfo.source) html += chip(`src=${tcpInfo.source}`);
      if (pose.xyz)
        html += chip(
          "xyz=[" +
            pose.xyz
              .map(function (v) {
                return Number(v).toFixed(3);
              })
              .join(",") +
            "]"
        );
      html += `</div>`;
    }
    const pts = Array.isArray(rep.points) ? rep.points : [];
    if (pts.length) {
      html += tableFromArray(
        pts.map(function (p, i) {
          const fl = p.flange || {};
          const tip = p.tcp_pose || {};
          return {
            i: i,
            id: p.id,
            ok: p.ok === true ? "✓" : "✗",
            flange_mm:
              fl.pos_err_mm != null ? Number(fl.pos_err_mm).toFixed(2) : "",
            tcp_mm:
              tip.pos_err_mm != null ? Number(tip.pos_err_mm).toFixed(2) : "",
            flange_ok:
              fl.checked === false ? "—" : fl.ok === true ? "✓" : fl.checked ? "✗" : "",
            tcp_ok:
              tip.checked === false
                ? "—"
                : tip.ok === true
                  ? "✓"
                  : tip.checked
                    ? "✗"
                    : "",
            fail: p.fail_class || "",
            msg: p.message || "",
          };
        }),
        "points_flange_tcp"
      );
    }
    const cmp = Array.isArray(rep.compare) ? rep.compare : [];
    if (cmp.length) {
      html += tableFromArray(
        cmp.map(function (c, i) {
          return {
            i: i,
            id: c.id,
            before_mm:
              c.before_pos_err_mm != null
                ? Number(c.before_pos_err_mm).toFixed(2)
                : "",
            after_mm:
              c.after_pos_err_mm != null
                ? Number(c.after_pos_err_mm).toFixed(2)
                : "",
            delta_mm:
              c.delta_mm != null ? Number(c.delta_mm).toFixed(2) : "",
          };
        }),
        "before_after"
      );
    }
    const snap = rep.snapshot || {};
    if (snap.viz || snap.tool) {
      const viz = snap.viz || {};
      const tool = snap.tool || {};
      html += `<div class="subhead">R6 快照</div><div class="viz-chips">`;
      if (snap.profile_id) html += chip(`profile=${snap.profile_id}`);
      if (viz.mirror_y != null) html += chip(`mirror_y=${!!viz.mirror_y}`);
      if (tool.name) html += chip(`tool=${tool.name}`);
      if (tool.enabled != null) html += chip(`tool_on=${!!tool.enabled}`);
      html += `</div>`;
    }
    html += `<details class="r1-raw-details"><summary class="json-summary-row"><span>完整结构树</span> <button type="button" class="btn ghost compact json-copy-btn" data-copy-json="rawPane" title="复制原始 JSON">复制</button></summary><div class="json-tree">${renderTree(
      payload
    )}</div></details>`;
    return html;
  }

  function visualizeG4Bench(payload, call) {
    const rep = payload.report || {};
    const sum = rep.summary || {};
    const thr = rep.thresholds || {};
    const gate = String(rep.gate || (payload.ok ? "PASS" : "FAIL"));
    const passGate = gate === "PASS";
    let html = "";
    html += `<div class="r1-verdict ${passGate ? "ok" : "fail"}">`;
    html += `<div class="r1-verdict-title">G4 跑分 ${escapeHtml(gate)}</div>`;
    html += `<div class="r1-verdict-sub">${escapeHtml(
      String(rep.ui_blurb || payload.error || "")
    )}</div>`;
    html += `</div>`;
    const chips = [];
    if (call) chips.push(chip(`${call.method || "POST"} G4/run`));
    chips.push(chip(`gate=${gate}`, passGate ? "ok" : "fail"));
    if (sum.success_rate != null)
      chips.push(
        chip(
          `success=${(Number(sum.success_rate) * 100).toFixed(1)}%`,
          thr.gate_success_rate === false ? "fail" : "ok"
        )
      );
    if (sum.p95_plan_time_s != null)
      chips.push(
        chip(
          `p95=${Number(sum.p95_plan_time_s).toFixed(2)}s`,
          thr.gate_p95 === false ? "fail" : "ok"
        )
      );
    chips.push(
      chip(`trials=${sum.n_ok != null ? sum.n_ok + "/" + sum.n_trials : "—"}`)
    );
    if (sum.check_executable != null)
      chips.push(chip(`G3=${!!sum.check_executable}`));
    if (thr.success_rate_min != null)
      chips.push(chip(`min≥${thr.success_rate_min}`));
    html += `<div class="viz-chips">${chips.join("")}</div>`;

    const fails = rep.fail_counts || {};
    const failEntries = Object.keys(fails).filter(function (k) {
      return Number(fails[k]) > 0;
    });
    if (failEntries.length) {
      html +=
        `<div class="subhead">失败分类</div><div class="r1-faults">` +
        failEntries
          .map(function (k) {
            return `<code>${escapeHtml(String(k))}:${fails[k]}</code>`;
          })
          .join(" ") +
        `</div>`;
    }

    const trials = Array.isArray(rep.trials) ? rep.trials : [];
    if (trials.length) {
      html += tableFromArray(
        trials.map(function (t, i) {
          return {
            i: i,
            scene: t.scene_id,
            pair: t.pose_pair_id || "",
            ok: t.ok === true ? "✓" : "✗",
            time_s:
              t.plan_time_s != null ? Number(t.plan_time_s).toFixed(3) : "",
            wp: t.n_waypoints != null ? t.n_waypoints : "",
            len:
              t.path_length != null ? Number(t.path_length).toFixed(3) : "",
            turns: t.n_turns != null ? t.n_turns : "",
            fail: t.fail_class || "",
            gate: t.gate || "",
          };
        }),
        "trials"
      );
    }

    html += `<details class="r1-raw-details"><summary class="json-summary-row"><span>完整结构树</span> <button type="button" class="btn ghost compact json-copy-btn" data-copy-json="rawPane" title="复制原始 JSON">复制</button></summary><div class="json-tree">${renderTree(
      payload
    )}</div></details>`;
    return html;
  }

  function isG6DiagnosePayload(payload) {
    return !!(
      payload &&
      (payload.module_id === "G6" ||
        (payload.report &&
          Array.isArray(payload.report.reason_codes) &&
          payload.report.plan_params != null))
    );
  }

  function visualizeG6Diagnose(payload, call) {
    const rep = payload.report || {};
    const gate = String(rep.gate || (payload.ok ? "DIAGNOSED" : "NO_PLAN"));
    const passGate = gate === "DIAGNOSED" || gate === "RETRY_PASS" || gate === "OK";
    let html = `<div class="r1-verdict ${
      passGate ? "ok" : gate === "NO_PLAN" ? "" : "fail"
    }">`;
    html += `<div class="r1-verdict-title">G6 规划诊断 ${escapeHtml(gate)}</div>`;
    html += `<div class="muted">${escapeHtml(rep.ui_blurb || payload.error || "")}</div></div>`;
    const chips = [];
    if (call) chips.push(chip(`${call.method || "POST"} G6/run`));
    chips.push(chip(`gate=${gate}`, passGate ? "ok" : "fail"));
    const codes = Array.isArray(rep.reason_codes) ? rep.reason_codes : [];
    codes.forEach(function (c) {
      chips.push(
        chip(String(c), c === "OK" ? "ok" : c === "NO_LAST_PLAN" ? "" : "fail")
      );
    });
    const pp = rep.plan_params || {};
    if (pp.algorithm) chips.push(chip(`algo=${pp.algorithm}`));
    if (pp.seed_used != null) chips.push(chip(`seed_used=${pp.seed_used}`));
    else if (pp.seed != null) chips.push(chip(`seed=${pp.seed}`));
    if (pp.path_optimize != null) chips.push(chip(`R5=${!!pp.path_optimize}`));
    if (pp.traj_optimize != null) chips.push(chip(`R9=${!!pp.traj_optimize}`));
    if (pp.timeout_s != null) chips.push(chip(`timeout=${pp.timeout_s}s`));
    if (pp.max_iterations != null) chips.push(chip(`iters=${pp.max_iterations}`));
    if (pp.profile_id) chips.push(chip(`profile=${pp.profile_id}`));
    if (pp.scene_id) chips.push(chip(`scene=${pp.scene_id}`));
    html += `<div class="viz-chips">${chips.join("")}</div>`;

    const sum = rep.result_summary || {};
    if (sum && (sum.message || sum.n_waypoints != null)) {
      html += `<div class="subhead">最近规划</div><div class="viz-chips">`;
      html += chip(`ok=${!!sum.ok}`, sum.ok ? "ok" : "fail");
      if (sum.n_waypoints != null) html += chip(`wp=${sum.n_waypoints}`);
      if (sum.planning_time_ms != null)
        html += chip(`t=${Number(sum.planning_time_ms).toFixed(0)}ms`);
      if (sum.message)
        html += chip(String(sum.message).slice(0, 80));
      html += `</div>`;
    }

    const chain = Array.isArray(rep.retry_chain) ? rep.retry_chain : [];
    if (chain.length) {
      html += tableFromArray(
        chain.map(function (r, i) {
          return {
            i: i,
            from: r.from_seed,
            to: r.to_seed,
            ok: r.ok === true ? "✓" : r.ok === false ? "✗" : "",
            wp: r.n_waypoints != null ? r.n_waypoints : "",
            msg: r.message || r.error || "",
          };
        }),
        "retry_chain"
      );
    }
    return html;
  }

  function isG9ToppPayload(payload) {
    return !!(
      payload &&
      (payload.module_id === "G9" ||
        payload.plugin === "g9.topp_lite.v1" ||
        (payload.report &&
          payload.report.plugin_kind === "topp_retime" &&
          payload.report.plugin) ||
        (payload.plugin_kind === "topp_retime" && payload.plugin))
    );
  }

  function visualizeG9Topp(payload, call) {
    const rep = payload.report || payload || {};
    const gate = String(
      rep.gate || (payload && payload.ok ? "PASS" : payload && payload.plugin ? "OK" : "FAIL")
    );
    const passGate =
      gate === "PASS" || gate === "WARN" || gate === "RESTORED" || gate === "OK";
    let html = `<div class="r1-verdict ${passGate ? "ok" : "fail"}">`;
    html += `<div class="r1-verdict-title">G9 TOPP ${escapeHtml(gate)}</div>`;
    html += `<div class="muted">${escapeHtml(
      rep.ui_blurb || (payload && payload.error) || ""
    )}</div></div>`;
    const chips = [];
    if (call) chips.push(chip(`${call.method || "POST"} ${call.path || "G9"}`));
    chips.push(chip(`gate=${gate}`, passGate ? "ok" : "fail"));
    const plugin = rep.plugin || payload.plugin;
    if (plugin) chips.push(chip(String(plugin), "ok"));
    const toppMethod =
      rep.method ||
      (rep.topp && rep.topp.method) ||
      (rep.baseline && rep.baseline.method);
    if (toppMethod) chips.push(chip(`method=${toppMethod}`, "ok"));
    if (rep.profile) chips.push(chip(`profile=${rep.profile}`, "ok"));
    if (rep.geometry_fixed) chips.push(chip("geometry=fixed", "ok"));
    if (rep.compare_only) chips.push(chip("compare_only", "ok"));
    if (rep.baseline_snapshotted) chips.push(chip("baseline=snap", "ok"));
    const before =
      rep.duration_before_s != null
        ? rep.duration_before_s
        : payload.duration_before_s;
    const after =
      rep.duration_after_s != null
        ? rep.duration_after_s
        : payload.duration_after_s;
    if (before != null) chips.push(chip(`before=${Number(before).toFixed(3)}s`));
    if (after != null)
      chips.push(chip(`after=${Number(after).toFixed(3)}s`, "ok"));
    const ratio =
      rep.duration_ratio != null ? rep.duration_ratio : payload.duration_ratio;
    if (ratio != null)
      chips.push(
        chip(
          `ratio=${Number(ratio).toFixed(3)}`,
          rep.shorter_or_equal !== false ? "ok" : "fail"
        )
      );
    const peaks = rep.peaks || payload.peaks || {};
    if (peaks.qd_max_rad_s != null)
      chips.push(chip(`peak|qd|=${Number(peaks.qd_max_rad_s).toFixed(3)}`));
    if (peaks.qdd_max_rad_s2 != null)
      chips.push(chip(`peak|qdd|=${Number(peaks.qdd_max_rad_s2).toFixed(3)}`));
    const peakTau =
      peaks.peak_tau_max_nm != null
        ? peaks.peak_tau_max_nm
        : rep.peak_tau_max_nm != null
          ? rep.peak_tau_max_nm
          : rep.topp && rep.topp.peak_tau_max_nm != null
            ? rep.topp.peak_tau_max_nm
            : null;
    if (peakTau != null)
      chips.push(
        chip(
          `peak|tau|=${Number(peakTau).toFixed(2)}Nm`,
          peaks.torque_ok === false || rep.torque_ok === false ? "fail" : "ok"
        )
      );
    const tauLim =
      rep.tau_max != null
        ? rep.tau_max
        : rep.topp && rep.topp.tau_max != null
          ? rep.topp.tau_max
          : peaks.tau_max;
    if (Array.isArray(tauLim) && tauLim.length)
      chips.push(
        chip(
          `tau_max=${Number(tauLim[0]).toFixed(0)}${tauLim.length > 1 ? "…" : ""}Nm`
        )
      );
    else if (typeof tauLim === "number")
      chips.push(chip(`tau_max=${Number(tauLim).toFixed(0)}Nm`));
    if (rep.torque_ok === true || peaks.torque_ok === true)
      chips.push(chip("torque=ok", "ok"));
    else if (rep.torque_ok === false || peaks.torque_ok === false)
      chips.push(chip("torque=fail", "fail"));
    if (rep.n_waypoints != null) chips.push(chip(`wp=${rep.n_waypoints}`));
    const ver = (rep.verify || {}).ok;
    if (ver === true) chips.push(chip("collision=ok", "ok"));
    else if (ver === false) chips.push(chip("collision=fail", "fail"));
    const exe = rep.executability;
    if (exe && exe.ok === true) chips.push(chip("exec=ok", "ok"));
    else if (exe && exe.ok === false)
      chips.push(chip(`exec=fail n=${exe.n_faults || "?"}`, "fail"));
    html += `<div class="viz-chips">${chips.join("")}</div>`;
    if (rep.note)
      html += `<p class="muted recipe-field-hint">${escapeHtml(String(rep.note))}</p>`;
    return html;
  }

  function isG7SegmentPayload(payload) {
    return !!(
      payload &&
      (payload.module_id === "G7" ||
        (payload.report &&
          (payload.report.contract_version || payload.report.version) &&
          Array.isArray(payload.report.sequence) &&
          payload.report.approach))
    );
  }

  function visualizeG7Segments(payload, call) {
    const rep = payload.report || {};
    const gate = String(rep.gate || (payload.ok ? "PASS" : "FAIL"));
    const passGate = gate === "PASS" || gate === "TEMPLATE";
    let html = `<div class="r1-verdict ${
      passGate ? "ok" : "fail"
    }">`;
    html += `<div class="r1-verdict-title">G7 段模板 ${escapeHtml(gate)}</div>`;
    html += `<div class="muted">${escapeHtml(rep.ui_blurb || payload.error || "")}</div></div>`;
    const chips = [];
    if (call) chips.push(chip(`${call.method || "POST"} G7/run`));
    chips.push(chip(`gate=${gate}`, passGate ? "ok" : "fail"));
    const ver = rep.contract_version || rep.version;
    if (ver) chips.push(chip(`contract=${ver}`, "ok"));
    if (rep.approach_blend != null)
      chips.push(chip(`blend=${Number(rep.approach_blend).toFixed(2)}`));
    const sum = rep.summary || {};
    if (sum.n_legs != null)
      chips.push(chip(`legs ${sum.n_ok || 0}/${sum.n_legs}`));
    if (sum.n_merged_waypoints != null)
      chips.push(chip(`merged_wp=${sum.n_merged_waypoints}`));
    if (sum.store && sum.store.timed)
      chips.push(chip("timed=yes", "ok"));
    html += `<div class="viz-chips">${chips.join("")}</div>`;
    const legs = Array.isArray(rep.legs) ? rep.legs : [];
    if (legs.length) {
      html += tableFromArray(
        legs.map(function (L, i) {
          return {
            i: i,
            id: L.id,
            ok: L.ok === true ? "✓" : L.ok === false ? "✗" : "",
            wp: L.n_waypoints != null ? L.n_waypoints : L.n_path || "",
            seed: L.seed_used != null ? L.seed_used : "",
            msg: L.message || "",
          };
        }),
        "g7_legs"
      );
    }
    if (Array.isArray(rep.sequence) && rep.sequence.length) {
      html += `<div class="subhead">sequence</div><div class="viz-chips">`;
      rep.sequence.forEach(function (s) {
        html += chip(String(s));
      });
      html += `</div>`;
    }
    return html;
  }

  function visualizeG3Gate(payload, call) {
    const rep = payload.report || {};
    const gate = String(rep.gate || (payload.ok ? "PASS" : "REJECT"));
    const passGate = gate === "PASS";
    // Recipe may mark REJECT as intentional success via expectBodyOk=false;
    // visualization still shows the gate color, with clear copy.
    let html = "";
    html += `<div class="r1-verdict ${passGate ? "ok" : "fail"}">`;
    html += `<div class="r1-verdict-title">G3 门禁 ${escapeHtml(gate)}</div>`;
    html += `<div class="r1-verdict-sub">${escapeHtml(
      String(rep.ui_blurb || payload.error || "")
    )}</div>`;
    html += `</div>`;
    const chips = [];
    if (call) chips.push(chip(`${call.method || "POST"} G3/run`));
    chips.push(chip(`gate=${gate}`, passGate ? "ok" : "fail"));
    chips.push(
      chip(
        `require=${rep.require_executable !== false}`,
        rep.require_executable === false ? "fail" : "ok"
      )
    );
    if (rep.include_tt != null)
      chips.push(chip(`include_tt=${!!rep.include_tt}`));
    const codes = Array.isArray(rep.fault_codes) ? rep.fault_codes : [];
    if (codes.length) chips.push(chip(`codes:${codes.length}`, "fail"));
    html += `<div class="viz-chips">${chips.join("")}</div>`;
    if (codes.length) {
      html +=
        `<div class="subhead">故障分类</div><div class="r1-faults">` +
        codes
          .map(function (c) {
            return `<code>${escapeHtml(String(c))}</code>`;
          })
          .join(" ") +
        `</div>`;
    }
    const tax = Array.isArray(rep.fault_taxonomy) ? rep.fault_taxonomy : [];
    if (tax.length) {
      html += tableFromArray(
        tax.slice(0, 24).map(function (t, i) {
          return {
            i: i,
            code: t.code,
            message: t.message,
            joint: t.joint != null ? t.joint : "",
            t: t.t != null ? t.t : "",
          };
        }),
        "fault_taxonomy"
      );
    }
    html += `<details class="r1-raw-details"><summary class="json-summary-row"><span>完整结构树</span> <button type="button" class="btn ghost compact json-copy-btn" data-copy-json="rawPane" title="复制原始 JSON">复制</button></summary><div class="json-tree">${renderTree(
      payload
    )}</div></details>`;
    return html;
  }

  function isEc616PullPayload(payload) {
    if (isG2InjectPayload(payload)) return false;
    return !!(
      payload &&
      typeof payload === "object" &&
      payload.execution &&
      typeof payload.execution === "object" &&
      (Array.isArray(payload.execution.measured) || payload.execution.stop_reason)
    );
  }

  function visualizeG2Inject(payload, call) {
    const ex = payload.execution || {};
    const mats = payload.materials || {};
    const sc = payload.scenario || {};
    const stop = ex.stop_reason || mats.stop_reason || "—";
    const expect = payload.primary_expect || (sc.expect && sc.expect[0]) || "—";
    // G2: execution failing with the expected fault IS the pass condition.
    const ok = payload.ok === true || payload.primary_hit === true;
    const sid = mats.scenario_id || sc.id || "—";
    let html = "";
    html += `<div class="r1-verdict ${ok ? "ok" : "fail"}">`;
    html += `<div class="r1-verdict-title">${
      ok ? "G2 注入通过（失败即成功）" : "G2 注入未通过"
    } · 期望 ${escapeHtml(String(expect))} · 实际 ${escapeHtml(String(stop))}</div>`;
    html += `<div class="r1-verdict-sub">剧本 ${escapeHtml(String(sid))} · ${
      mats.dry_run !== false ? "dry_run（软件注入）" : "live"
    } · enable/watchdog/reconnect/限幅/急停均同：打出目标停因才算过</div>`;
    html += `</div>`;
    const chips = [];
    if (call) chips.push(chip(`${call.method || "POST"} g2/run-scenario`));
    chips.push(chip(`scenario=${sid}`, ok ? "ok" : "fail"));
    chips.push(chip(`stop=${stop}`, ok ? "ok" : "fail"));
    chips.push(
      chip(
        `exec.ok=${ex.ok === true}`,
        ex.ok === true ? "fail" : ok ? "ok" : ""
      )
    );
    if (payload.primary_hit != null)
      chips.push(chip(`primary_hit=${payload.primary_hit}`, ok ? "ok" : "fail"));
    if (Array.isArray(mats.observed_states) && mats.observed_states.length)
      chips.push(chip(`states:${mats.observed_states.length}`));
    html += `<div class="viz-chips">${chips.join("")}</div>`;
    if (payload.ui_blurb)
      html += `<p class="muted">${escapeHtml(String(payload.ui_blurb))}</p>`;
    if (Array.isArray(mats.observed_states) && mats.observed_states.length) {
      html +=
        `<div class="subhead">observed_states</div><div class="r1-faults">` +
        mats.observed_states
          .map(function (s) {
            return `<code>${escapeHtml(String(s))}</code>`;
          })
          .join(" ") +
        `</div>`;
    }
    if (Array.isArray(mats.log_events) && mats.log_events.length) {
      html +=
        `<div class="subhead">log_events</div><div class="r1-faults">` +
        mats.log_events
          .map(function (s) {
            return `<code>${escapeHtml(String(s))}</code>`;
          })
          .join(" ") +
        `</div>`;
    }
    if (Array.isArray(ex.faults) && ex.faults.length) {
      html +=
        `<div class="subhead">执行故障（期望出现）</div><div class="r1-faults">` +
        ex.faults
          .map(function (f) {
            return `<code>${escapeHtml(String(f))}</code>`;
          })
          .join(" ") +
        `</div>`;
    }
    html += `<details class="r1-raw-details"><summary class="json-summary-row"><span>完整结构树</span> <button type="button" class="btn ghost compact json-copy-btn" data-copy-json="rawPane" title="复制原始 JSON">复制</button></summary><div class="json-tree">${renderTree(
      payload
    )}</div></details>`;
    return html;
  }

  function trackingReportOf(payload) {
    const outer = payload && payload.report;
    if (!outer || typeof outer !== "object") return null;
    if (outer.report && typeof outer.report === "object") return outer.report;
    if (outer.peak_e_q_max_deg != null || Array.isArray(outer.samples)) return outer;
    return outer;
  }

  function metricCard(label, value, hint, tone) {
    return (
      `<div class="r1-metric${tone ? " " + tone : ""}">` +
      `<div class="r1-metric-k">${escapeHtml(label)}</div>` +
      `<div class="r1-metric-v">${escapeHtml(String(value))}</div>` +
      (hint ? `<div class="r1-metric-h">${escapeHtml(hint)}</div>` : "") +
      `</div>`
    );
  }

  function sparklineSvg(values, opts) {
    opts = opts || {};
    const w = opts.w || 360;
    const h = opts.h || 72;
    const thr = opts.threshold;
    if (!values || !values.length) {
      return `<div class="muted">无误差采样</div>`;
    }
    const nums = values.map(Number).filter(function (x) {
      return isFinite(x);
    });
    if (!nums.length) return `<div class="muted">无误差采样</div>`;
    const minV = 0;
    const maxV = Math.max.apply(null, nums.concat(thr != null ? [Number(thr)] : []));
    const span = Math.max(1e-6, maxV - minV);
    const pad = 4;
    const pts = nums
      .map(function (v, i) {
        const x = pad + (i / Math.max(1, nums.length - 1)) * (w - pad * 2);
        const y = h - pad - ((v - minV) / span) * (h - pad * 2);
        return x.toFixed(1) + "," + y.toFixed(1);
      })
      .join(" ");
    let thrLine = "";
    if (thr != null && isFinite(Number(thr))) {
      const y =
        h - pad - ((Number(thr) - minV) / span) * (h - pad * 2);
      thrLine =
        `<line x1="${pad}" y1="${y.toFixed(1)}" x2="${(w - pad).toFixed(
          1
        )}" y2="${y.toFixed(1)}" class="r1-spark-thr" />` +
        `<text x="${(w - pad).toFixed(1)}" y="${Math.max(12, y - 4).toFixed(
          1
        )}" class="r1-spark-label" text-anchor="end">阈值 ${Number(thr).toFixed(
          2
        )}°</text>`;
    }
    return (
      `<svg class="r1-spark" viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="跟踪误差曲线">` +
      `<polyline class="r1-spark-line" points="${pts}" fill="none" />` +
      thrLine +
      `</svg>`
    );
  }

  function commandOpBars(commands) {
    if (!Array.isArray(commands) || !commands.length) return "";
    const counts = {};
    commands.forEach(function (c) {
      const op = String((c && c.op) || "?");
      counts[op] = (counts[op] || 0) + 1;
    });
    const entries = Object.keys(counts).map(function (k) {
      return { op: k, n: counts[k] };
    });
    entries.sort(function (a, b) {
      return b.n - a.n;
    });
    const maxN = Math.max.apply(
      null,
      entries.map(function (e) {
        return e.n;
      })
    );
    return (
      `<div class="subhead">命令方言构成</div><div class="r1-op-bars">` +
      entries
        .map(function (e) {
          const pct = Math.max(4, Math.round((100 * e.n) / maxN));
          return (
            `<div class="r1-op-row"><span class="r1-op-name">${escapeHtml(
              e.op
            )}</span>` +
            `<span class="r1-op-track"><i style="width:${pct}%"></i></span>` +
            `<span class="r1-op-n">${e.n}</span></div>`
          );
        })
        .join("") +
      `</div>`
    );
  }

  function measuredPreviewRows(measured) {
    if (!Array.isArray(measured) || !measured.length) return [];
    const take = measured.slice(0, 10).concat(
      measured.length > 14 ? measured.slice(-4) : []
    );
    return take.map(function (fr, idx) {
      const q = fr.q_rad || fr.q || [];
      const row = {
        t: fr.t,
        t_nom: fr.t_nom_followed,
      };
      for (let j = 0; j < Math.min(6, q.length); j++) {
        row["q" + j + "_deg"] = Number((Number(q[j]) * 180) / Math.PI).toFixed(2);
      }
      row._i = idx;
      return row;
    });
  }

  function visualizeEc616Pull(payload, call) {
    const ex = payload.execution || {};
    const outer = payload.report || {};
    const tr = trackingReportOf(payload) || {};
    const thr = tr.thresholds || {};
    const samples = Array.isArray(tr.samples) ? tr.samples : [];
    const eSeries = samples.map(function (s) {
      return Number(s.e_q_max_deg);
    });
    const stop = ex.stop_reason || tr.stop_reason || "—";
    const ok = !!(payload.ok && (tr.ok != null ? tr.ok : ex.ok));
    const dry = ex.dry_run !== false;
    const peak = tr.peak_e_q_max_deg;
    const lag = tr.max_lag_s;
    const over = tr.over_tick_ratio;
    const eMax = thr.e_max_deg != null ? thr.e_max_deg : 3;
    const lagMax = thr.lag_max_s != null ? thr.lag_max_s : 0.2;

    let html = "";
    html += `<div class="r1-verdict ${ok ? "ok" : "fail"}">`;
    html += `<div class="r1-verdict-title">${ok ? "R1 通过" : "R1 未通过"} · ${escapeHtml(
      String(stop)
    )}</div>`;
    html += `<div class="r1-verdict-sub">${dry ? "dry_run（未连真机）" : "live"} · adapter ${escapeHtml(
      String(outer.adapter_id || payload.export && payload.export.adapter_id || "ec616_tt")
    )}${ex.config && ex.config.robot_ip ? " · IP " + escapeHtml(String(ex.config.robot_ip)) : ""}</div>`;
    html += `</div>`;

    const chips = [];
    if (call) chips.push(chip(`${call.method || "POST"} pull-run`));
    chips.push(chip(dry ? "dry_run" : "live", dry ? "" : "ok"));
    chips.push(chip(`stop=${stop}`, ok ? "ok" : "fail"));
    if (Array.isArray(ex.measured)) chips.push(chip(`measured:${ex.measured.length}`));
    if (tr.n_nominal != null) chips.push(chip(`nominal:${tr.n_nominal}`));
    if (ex.n_commands != null) chips.push(chip(`cmds:${ex.n_commands}`));
    if (Array.isArray(ex.faults) && ex.faults.length)
      chips.push(chip(`faults:${ex.faults.length}`, "fail"));
    if (payload.safety && payload.safety.phase)
      chips.push(chip(`phase=${payload.safety.phase}`, ok ? "ok" : "fail"));
    if (payload.safety && payload.safety.last_fault)
      chips.push(chip(`fault=${payload.safety.last_fault}`, "fail"));
    html += `<div class="viz-chips">${chips.join("")}</div>`;

    html += `<div class="r1-metrics">`;
    html += metricCard(
      "峰值跟踪误差",
      peak != null ? Number(peak).toFixed(3) + "°" : "—",
      "阈值 " + eMax + "°",
      peak != null && Number(peak) > Number(eMax) ? "warn" : "ok"
    );
    html += metricCard(
      "最大滞后",
      lag != null ? Number(lag).toFixed(4) + " s" : "—",
      "阈值 " + lagMax + " s",
      lag != null && Number(lag) > Number(lagMax) ? "warn" : "ok"
    );
    html += metricCard(
      "超差占比",
      over != null ? (Number(over) * 100).toFixed(1) + "%" : "—",
      "debounce=" + (thr.fault_debounce != null ? thr.fault_debounce : 3)
    );
    html += metricCard(
      "时长 / 采样",
      (tr.duration_s != null ? Number(tr.duration_s).toFixed(3) + "s" : "—") +
        " · " +
        (tr.n_measured != null ? tr.n_measured : ex.n_measured || 0) +
        "/" +
        (tr.n_nominal != null ? tr.n_nominal : "—"),
      "measured / nominal"
    );
    html += `</div>`;

    html += `<div class="subhead">跟踪误差 e_max(t)（°）</div>`;
    html += `<div class="r1-spark-wrap">${sparklineSvg(eSeries, {
      threshold: eMax,
    })}</div>`;

    if (samples.length) {
      const flat = samples.map(function (s) {
        return {
          t: s.t,
          e_max_deg: s.e_q_max_deg,
          lag_s: s.lag_s,
          behind_ok: s.behind_ok,
          q_meas0: Array.isArray(s.q_meas_deg) ? s.q_meas_deg[0] : "",
          q_cmd0: Array.isArray(s.q_cmd_deg) ? s.q_cmd_deg[0] : "",
        };
      });
      html += tableFromArray(flat, "analyze.samples（误差抽样）");
    }

    const measRows = measuredPreviewRows(ex.measured || []);
    if (measRows.length) {
      html += tableFromArray(measRows, "execution.measured（节选，°）");
    }

    // command dialect from recipeCtx export if present on payload
    if (payload._commands) html += commandOpBars(payload._commands);
    else if (recipeCtx && Array.isArray(recipeCtx.commands))
      html += commandOpBars(recipeCtx.commands);

    if (Array.isArray(ex.faults) && ex.faults.length) {
      html += `<div class="subhead">故障</div><div class="r1-faults">${ex.faults
        .map(function (f) {
          return `<code>${escapeHtml(String(f))}</code>`;
        })
        .join(" ")}</div>`;
    }

    html += `<details class="r1-raw-details"><summary class="json-summary-row"><span>完整结构树</span> <button type="button" class="btn ghost compact json-copy-btn" data-copy-json="rawPane" title="复制原始 JSON">复制</button></summary><div class="json-tree">${renderTree(
      payload
    )}</div></details>`;
    return html;
  }

  function explainPrefix(payload, call, opts) {
    if (window.ArmClientResultExplain && ArmClientResultExplain.render) {
      try {
        return ArmClientResultExplain.render(payload, call, opts || {}) || "";
      } catch (_) {
        return "";
      }
    }
    return "";
  }

  function friendlyTableTitle(key) {
    if (window.ArmClientResultExplain && ArmClientResultExplain.labelForKey) {
      return ArmClientResultExplain.labelForKey(key);
    }
    return key;
  }

  function visualizePayload(payload, call) {
    const prefix = explainPrefix(payload, call);
    let body = "";
    if (isG11DynamicsPayload(payload)) body = visualizeG11Dynamics(payload, call);
    else if (isG2InjectPayload(payload)) body = visualizeG2Inject(payload, call);
    else if (isG5CalibPayload(payload)) body = visualizeG5Calib(payload, call);
    else if (isG9ToppPayload(payload)) body = visualizeG9Topp(payload, call);
    else if (isG7SegmentPayload(payload)) body = visualizeG7Segments(payload, call);
    else if (isG6DiagnosePayload(payload)) body = visualizeG6Diagnose(payload, call);
    else if (isG4BenchPayload(payload)) body = visualizeG4Bench(payload, call);
    else if (isG3GatePayload(payload)) body = visualizeG3Gate(payload, call);
    else if (isEc616PullPayload(payload)) body = visualizeEc616Pull(payload, call);
    else body = visualizeGenericPayload(payload, call);

    return (
      prefix +
      '<section class="rx-viz-body" aria-label="结果可视化细节">' +
      '<div class="rx-viz-body-title">可视化细节</div>' +
      body +
      "</section>"
    );
  }

  function visualizeGenericPayload(payload, call) {
    const chips = [];
    if (call) {
      chips.push(chip(`${call.method} ${call.path}`));
      chips.push(chip(`HTTP ${call.status}`, call.ok ? "ok" : "fail"));
      chips.push(chip(`${call.elapsed_ms} ms`));
    }
    if (payload && typeof payload === "object") {
      if ("ok" in payload) chips.push(chip(`ok=${payload.ok}`, payload.ok ? "ok" : "fail"));
      if ("success" in payload)
        chips.push(chip(`success=${payload.success}`, payload.success ? "ok" : "fail"));
      if (payload.dof != null) chips.push(chip(`dof=${payload.dof}`));
      if (payload.mode) chips.push(chip(`mode=${payload.mode}`));
      if (payload.session_id || (payload.session && payload.session.session_id))
        chips.push(
          chip(
            `session=${payload.session_id || payload.session.session_id}`
          )
        );
      for (const key of ["adapters", "algorithms", "profiles", "obstacles", "commands", "nominal", "measured", "frames", "samples", "path", "waypoints"]) {
        if (Array.isArray(payload[key])) chips.push(chip(`${key}:${payload[key].length}`));
      }
      if (payload.trajectory && typeof payload.trajectory === "object") {
        const t = payload.trajectory;
        if (Array.isArray(t.samples)) chips.push(chip(`samples:${t.samples.length}`));
        if (t.duration_s != null) chips.push(chip(`T=${t.duration_s}s`));
      }
      if (payload.export && typeof payload.export === "object") {
        if (payload.export.n_commands != null)
          chips.push(chip(`export.cmds=${payload.export.n_commands}`));
      }
      if (payload.loaded && typeof payload.loaded === "object") {
        if (payload.loaded.dof != null) chips.push(chip(`dof=${payload.loaded.dof}`));
        if (payload.profile && payload.profile.id)
          chips.push(chip(`profile=${payload.profile.id}`));
      }
      if (payload.algorithm) chips.push(chip(`algo=${payload.algorithm}`));
      if (payload.job_id) chips.push(chip(`job=${payload.job_id}`));
      if (Array.isArray(payload.path) && payload.path.length)
        chips.push(chip(`path:${payload.path.length}`));
    }

    let html = `<div class="viz-chips">${chips.join("")}</div>`;

    if (payload && typeof payload === "object") {
      if (Array.isArray(payload.commands) && payload.commands.length) {
        html += commandOpBars(payload.commands);
      }
      for (const key of ["adapters", "algorithms", "profiles", "commands", "nominal", "measured", "frames", "samples", "runs", "results"]) {
        if (Array.isArray(payload[key]) && payload[key].length) {
          html += tableFromArray(payload[key], friendlyTableTitle(key));
        }
      }
      if (payload.trajectory && Array.isArray(payload.trajectory.samples)) {
        html += tableFromArray(
          payload.trajectory.samples,
          friendlyTableTitle("samples")
        );
      }
      if (Array.isArray(payload.path) && payload.path.length && Array.isArray(payload.path[0])) {
        html += tableFromArray(
          payload.path.map((q, i) => {
            const row = { i };
            q.forEach((v, j) => {
              row[`q${j}`] = Number(v).toFixed(4);
            });
            return row;
          }),
          friendlyTableTitle("path")
        );
      }
    }

    html += `<details class="r1-raw-details"><summary class="json-summary-row"><span>完整结构树（高级）</span> <button type="button" class="btn ghost compact json-copy-btn" data-copy-json="rawPane" title="复制原始 JSON">复制</button></summary><div class="json-tree">${renderTree(
      payload
    )}</div></details>`;
    return html;
  }

  let r1PlayTimer = null;

  function stopR1Playback() {
    if (r1PlayTimer) {
      clearInterval(r1PlayTimer);
      r1PlayTimer = null;
    }
  }

  async function fetchWorkspaceViz() {
    await fetch("/api/proxy-target", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(target()),
    });
    const r = await fetch("/api/viz/workspace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(target()),
    });
    const data = await r.json();
    if (!r.ok) {
      throw new Error(
        typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)
      );
    }
    return data;
  }

  function playPlanOnCanvas(workspace) {
    if (!vizReady || !ArmViz || !workspace) return;
    stopR1Playback();
    if (ArmViz.setPaused) ArmViz.setPaused(true);
    const data = Object.assign({}, workspace);
    if (!data.path_frames && Array.isArray(data.frames)) data.path_frames = data.frames;
    // Avoid clearing already-loaded URDF when dialect overlay omits urdf blob.
    if (!data.urdf && recipeCtx && recipeCtx.workspace && recipeCtx.workspace.urdf) {
      data.urdf = recipeCtx.workspace.urdf;
    }
    if (ArmViz.showWorkspace) {
      ArmViz.showWorkspace(data, {
        keepCamera: data.source === "dialect",
        fitCamera: data.source !== "dialect",
      });
    } else if (ArmViz.showTrajectory) {
      ArmViz.showTrajectory(data, {
        keepCamera: data.source === "dialect",
        fitCamera: data.source !== "dialect",
      });
    }
    const hasTraj =
      Array.isArray(data.traj_frames) && data.traj_frames.length > 1;
    if (ArmViz.setPlayMode) ArmViz.setPlayMode(hasTraj ? "trajectory" : "path");
    if (ArmViz.setRouteVisibility) {
      ArmViz.setRouteVisibility({ path: true, traj: hasTraj });
    }
    const isExc = data.source === "trajectory";
    const isDialect = data.source === "dialect";
    // Dialect nominal can be 1k+ points (G11); auto-play burns CPU/GPU — show static only.
    if (ArmViz.restartPlayback) ArmViz.restartPlayback();
    if (ArmViz.setPaused) ArmViz.setPaused(!!isDialect);
    const nPath = (data.path_frames || []).length;
    const nTraj = (data.traj_frames || []).length;
    if ($("vizHint")) {
      $("vizHint").textContent = isDialect
        ? "方言名义轨迹已上画布（静止，不自动播放）· " + (nTraj || nPath) + " 采样"
        : isExc
          ? "G11 激励轨迹播放中 · " + (nTraj || nPath) + " 采样"
          : hasTraj
            ? "规划轨迹动画播放中 · 路径 " + nPath + " 路点 · 轨迹 " + nTraj + " 采样"
            : "规划路径动画播放中 · " + nPath + " 路点";
    }
    if ($("liveJointReadout")) {
      const fr =
        (hasTraj ? data.traj_frames[0] : null) ||
        (data.path_frames && data.path_frames[0]) ||
        null;
      const tag = isDialect ? "方言预览" : isExc ? "激励回放" : "规划回放";
      $("liveJointReadout").textContent = fr && fr.q
        ? tag + " · q(rad) " + formatJoints(fr.q)
        : tag;
    }
  }

  function isPlanStepResult(stepId, payload) {
    if (stepId === "plan") return true;
    if (stepId === "g11_excitation") return true;
    if (!payload || typeof payload !== "object") return false;
    return (
      Array.isArray(payload.path) ||
      (payload.success != null && payload.algorithm != null) ||
      (payload.kind === "multisine" && payload.trajectory) ||
      (payload.ok && payload.n_excite_samples != null)
    );
  }

  function isExcitationStep(step) {
    if (!step) return false;
    if (step.id === "g11_excitation") return true;
    return String(step.op || "").indexOf("/api/model/dynamics/excitation") >= 0;
  }

  function isDialectTranslateStep(step) {
    if (!step) return false;
    const id = String(step.id || "");
    if (
      id === "export" ||
      id === "g7_export" ||
      id === "export_gate" ||
      /_export$/.test(id)
    ) {
      return true;
    }
    const op = String(step.op || "");
    if (op.indexOf("/api/execution/export") >= 0) return true;
    if (op.indexOf("/api/execution/preview") >= 0) return true;
    const title = String(step.title || "");
    if (/方言|翻译/.test(title) && /export|preview|契约/.test(op + id + title)) {
      return true;
    }
    return false;
  }

  function downsampleFrames(frames, maxN) {
    const list = Array.isArray(frames) ? frames : [];
    const cap = Math.max(8, maxN || 40);
    if (list.length <= cap) return list.slice();
    const stride = Math.max(1, Math.floor(list.length / cap));
    const out = [];
    for (let i = 0; i < list.length; i += stride) out.push(list[i]);
    if (out.length && out[out.length - 1] !== list[list.length - 1]) {
      out.push(list[list.length - 1]);
    }
    return out;
  }

  function workspaceFromDialectPayload(payload, baseWs) {
    if (
      payload &&
      (payload.commands_truncated ||
        (payload.summary && payload.summary.commands_truncated))
    ) {
      return null;
    }
    let nominal =
      (payload && Array.isArray(payload.nominal) && payload.nominal) ||
      (payload &&
        payload.export &&
        Array.isArray(payload.export.nominal) &&
        payload.export.nominal) ||
      null;
    if ((!nominal || !nominal.length) && payload && Array.isArray(payload.commands)) {
      nominal = [];
      for (let i = 0; i < payload.commands.length; i++) {
        const c = payload.commands[i];
        if (!c) continue;
        const op = String(c.op || "");
        if (
          op !== "tt_add_joint" &&
          op !== "writeServoj" &&
          op !== "writeTrajectoryPoint"
        ) {
          continue;
        }
        const q = c.joints_rad || c.q_rad || c.positions;
        if (!Array.isArray(q) || !q.length) continue;
        nominal.push({
          t: c.t != null ? Number(c.t) : nominal.length * 0.008,
          q_rad: q,
        });
      }
    }
    if (!nominal || !nominal.length) return null;
    const traj = [];
    for (let i = 0; i < nominal.length; i++) {
      const n = nominal[i];
      if (!n) continue;
      const q = n.q_rad || n.q || n.joints_rad;
      if (!Array.isArray(q) || !q.length) continue;
      traj.push({
        t: n.t != null ? Number(n.t) : i * 0.008,
        q: q.slice(),
      });
    }
    if (traj.length < 2) return null;
    const ws = Object.assign({}, baseWs || {});
    // Keep URDF / obstacles from base viz; replace timed samples with dialect nominal.
    if (baseWs && baseWs.urdf && !ws.urdf) ws.urdf = baseWs.urdf;
    // Sparse preview only — full TT streams (G11 ~1k+) must not drive the viz loop.
    const preview = downsampleFrames(traj, 24);
    ws.traj_frames = preview;
    ws.path_frames = downsampleFrames(traj, 40);
    ws.frames = preview;
    ws.source = "dialect";
    ws.adapter_id = (payload && payload.adapter_id) || ws.adapter_id;
    ws.trajectory = Object.assign({}, ws.trajectory || {}, {
      n_samples: traj.length,
      n_preview: preview.length,
      duration: traj[traj.length - 1].t,
      method: "dialect_nominal",
      autoplay: false,
    });
    return ws;
  }

  async function attachWorkspaceForStep(step, payload) {
    let ws = null;
    try {
      ws = await fetchWorkspaceViz();
    } catch (_e) {
      ws = recipeCtx.workspace || null;
    }
    if (isDialectTranslateStep(step)) {
      const dialectWs = workspaceFromDialectPayload(payload, ws);
      if (dialectWs) ws = dialectWs;
      else if (ws) ws = Object.assign({}, ws, { source: ws.source || "trajectory" });
    }
    return ws;
  }

  function playMeasuredOnCanvas(measured) {
    if (!vizReady || !ArmViz || !Array.isArray(measured) || !measured.length) return;
    const frames = measured
      .filter(function (fr) {
        return fr && (fr.q_rad || fr.q);
      })
      .map(function (fr) {
        return {
          t: fr.t != null ? Number(fr.t) : 0,
          q: fr.q_rad || fr.q,
        };
      });
    if (!frames.length) return;
    // Do not call showWorkspace here — it clears URDF when urdf is omitted.
    stopR1Playback();
    let i = 0;
    const stepMs = Math.max(20, Math.min(80, Math.floor(2400 / frames.length)));
    if (ArmViz.applyFrame) ArmViz.applyFrame(frames[0]);
    r1PlayTimer = setInterval(function () {
      i += 1;
      if (i >= frames.length) {
        stopR1Playback();
        if (ArmViz.applyFrame) ArmViz.applyFrame(frames[frames.length - 1]);
        if ($("vizHint"))
          $("vizHint").textContent =
            "R1 实测回放结束（" + frames.length + " 帧）· 见下方误差曲线";
        return;
      }
      if (ArmViz.applyFrame) ArmViz.applyFrame(frames[i]);
    }, stepMs);
    if ($("liveJointReadout")) {
      const last = frames[frames.length - 1];
      $("liveJointReadout").textContent =
        "R1 实测回放 · 末帧 q(rad) " + formatJoints(last.q);
    }
    if ($("vizHint"))
      $("vizHint").textContent =
        "R1 实测轨迹回放中（" + frames.length + " 帧）· 可在结果区查看误差曲线";
  }

  function showResult(op, stepResult, full) {
    const call = stepResult && stepResult.call;
    const payload =
      call && call.response_json != null
        ? call.response_json
        : call && call.response_text
          ? { text: call.response_text, content_type: call.content_type }
          : stepResult;
    const callForExplain =
      call ||
      (op
        ? {
            openapi_op: op,
            method: String(op).split(" ")[0],
            path: String(op).split(" ").slice(1).join(" "),
            status: null,
            ok: stepResult && stepResult.status === "passed",
            elapsed_ms: null,
          }
        : null);
    let html = visualizePayload(payload, callForExplain);
    if (stepResult && (stepResult.check_error || stepResult.status === "failed")) {
      html =
        `<div class="rx-step-flag fail"><strong>单测未通过</strong> · ${escapeHtml(
          stepResult.check_error || stepResult.status || "failed"
        )}</div>` + html;
    } else if (stepResult && stepResult.status === "passed") {
      html =
        `<div class="rx-step-flag ok"><strong>单测通过</strong>` +
        (op ? ` · ${escapeHtml(op)}` : "") +
        `</div>` +
        html;
    }
    $("vizPane").innerHTML = html;
    $("rawPane").textContent = JSON.stringify(
      full || { op, result: stepResult },
      null,
      2
    );
  }

  function setTab(name) {
    document.querySelectorAll(".result-tabs .tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.tab === name);
    });
    $("vizPane").classList.toggle("hidden", name !== "viz");
    $("rawPane").classList.toggle("hidden", name !== "raw");
  }

  async function loadDefaults() {
    try {
      const d = await (await fetch("/api/defaults")).json();
      const prefs = (Ux && Ux.loadPrefs && Ux.loadPrefs()) || {};
      if (prefs.baseUrl) $("baseUrl").value = prefs.baseUrl;
      else if (d.base_url) $("baseUrl").value = d.base_url;
      if (prefs.profileId) $("profileId").value = prefs.profileId;
      else if (d.profile_id) $("profileId").value = d.profile_id;
      else if ($("profileId") && !$("profileId").value)
        $("profileId").value = "elite_ec616";
      if (prefs.robotIp && $("robotIp")) $("robotIp").value = prefs.robotIp;
      if (d.timeout_s) $("timeoutS").value = d.timeout_s;
      if (typeof d.include_shutdown === "boolean")
        $("includeShutdown").checked = d.include_shutdown;
      $("targetPill").textContent = `目标 ${$("baseUrl").value || ""}`;
      setMidTab(prefs.midTab === "apis" ? "apis" : "recipes");
      persistTargetPrefs();
    } catch (_) {
      setMidTab("recipes");
    }
  }

  async function loadCases() {
    setBusy(true);
    setHealth("warn", "加载清单…");
    persistTargetPrefs();
    try {
      const r = await fetch("/api/cases/bundle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target()),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.detail || r.statusText);
      cases = data.cases || [];
      liveOptions = data.live_options || {};
      formSync.setLiveChoices((liveOptions && liveOptions.field_choices) || {});
      syncProfileSelect(target().profile_id);
      resultsByOp = {};
      selectedOp = null;
      currentDraft = null;
      refreshGroupFilter();
      renderCases();
      showDocs(null);
      $("reqBox").classList.add("hidden");
      $("vizPane").innerHTML = `<div class="empty-state"><div class="empty-title">已加载 ${cases.length} 个接口</div><p class="empty-desc">在中间列表点选，右侧查看说明后点「单测」。</p></div>`;
      $("rawPane").textContent = JSON.stringify(
        { count: cases.length, title: data.openapi_title, version: data.openapi_version },
        null,
        2
      );
      setHealth("ok", `清单 ${cases.length}`);
      $("targetPill").textContent = `目标 ${target().base_url}`;
      wf(
        { connect: true, catalog: true },
        "③ 可「准备工作区」或「跳过准备」，再选接口单测"
      );
      if (Ux && Ux.markAccept) {
        Ux.markAccept("connect", true);
        Ux.markAccept("catalog", true);
      }
      toast(`已加载 ${cases.length} 个接口`, "ok");
      refreshCanvas({ fitCamera: true, keepCamera: false }).catch(function () {});
    } catch (err) {
      setHealth("fail", "清单失败");
      $("rawPane").textContent = String(err);
      setTab("raw");
      toast(String(err.message || err), "err");
      wf({ connect: false, catalog: false }, "① 检查目标 Base URL 是否已启动 Planner");
    } finally {
      setBusy(false);
    }
  }

  async function prepare() {
    setBusy(true);
    setHealth("warn", "准备中…");
    if (Ux && Ux.setTaskProgress) Ux.setTaskProgress(true, "准备工作区…");
    try {
      const r = await fetch("/api/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...target(), reset_context: true }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.detail || r.statusText);
      updateCtx(data.context);
      for (const item of data.results || []) {
        if (item.result) resultsByOp[item.op] = item.result;
      }
      renderCases();
      $("vizPane").innerHTML = visualizePayload(data.context);
      $("rawPane").textContent = JSON.stringify(data, null, 2);
      setHealth(data.ok ? "ok" : "fail", data.ok ? "准备完成" : "准备失败");
      if (data.ok) {
        wf({ prepare: true }, "④ 工作区已就绪 · 点选接口单测或全部单测");
        if (Ux && Ux.markAccept) Ux.markAccept("prepare", true);
        toast("准备工作区完成", "ok");
      } else {
        toast("准备工作区未完全成功", "warn");
      }
    } catch (err) {
      setHealth("fail", "准备出错");
      $("rawPane").textContent = String(err);
      setTab("raw");
      toast(String(err.message || err), "err");
    } finally {
      if (Ux && Ux.setTaskProgress) Ux.setTaskProgress(false);
      setBusy(false);
    }
  }

  async function runSelected() {
    if (!selectedOp || busy) return;
    const c = cases.find((x) => x.key === selectedOp);
    if (c && c.destructive && !$("includeShutdown").checked) {
      $("vizPane").innerHTML = `<div class="muted">破坏性 shutdown：请勾选「允许 shutdown」。</div>`;
      setHealth("warn", "已拦截");
      toast("已拦截 shutdown · 如需测试请勾选「允许 shutdown」", "warn");
      if (Ux && Ux.markAccept) Ux.markAccept("shutdown_safe", true);
      return;
    }

    const needsBody = caseExpectsBody(c, currentDraft);
    let body = null;
    let body_provided = false;
    if (needsBody) {
      const parsed = parseBodyEditor();
      if (!parsed.ok) {
        $("vizPane").innerHTML = `<div class="muted">请求体 JSON 无效：${escapeHtml(
          parsed.error
        )}</div>`;
        setHealth("fail", "JSON 无效");
        toast("请求体 JSON 无效", "err");
        return;
      }
      body = parsed.value;
      body_provided = true;
    }
    const path_params = collectPathParams();
    const params = collectQueryParams();
    const params_provided = params != null;

    setBusy(true);
    resultsByOp[selectedOp] = { status: "running" };
    renderCases();
    setHealth("warn", "单测中…");
    try {
      const payload = {
        ...target(),
        op: selectedOp,
        auto_prereq: $("autoPrereq").checked,
        allow_destructive: $("includeShutdown").checked,
        reset_context: false,
        body,
        params,
        path_params: Object.keys(path_params).length ? path_params : null,
        body_provided,
        params_provided,
        history_kind: "unit",
        history_finish: true,
      };
      const r = await fetch("/api/cases/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await r.json();
      if (!r.ok)
        throw new Error(
          typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)
        );
      for (const pre of data.prereq_results || []) {
        if (pre.openapi_op) resultsByOp[pre.openapi_op] = pre;
      }
      if (data.result) resultsByOp[selectedOp] = data.result;
      else
        resultsByOp[selectedOp] = {
          status: "failed",
          check_error: data.error || "no result",
        };
      updateCtx(data.context);
      renderCases();
      showResult(selectedOp, resultsByOp[selectedOp], data);
      setTab("viz");
      setHealth(data.ok ? "ok" : "fail", data.ok ? "单测通过" : data.error || "单测失败");
      wf(
        { test: true, report: true },
        data.ok ? "⑤ 可查看报告；需要时运行全部单测" : "④ 单测失败 · 查看可视化/原始 JSON"
      );
      if (Ux && Ux.markAccept) {
        Ux.markAccept("test", true);
        Ux.markAccept("report", true);
      }
      toast(data.ok ? "单测通过" : data.error || "单测失败", data.ok ? "ok" : "err");
      refreshHistoryList();
    } catch (err) {
      resultsByOp[selectedOp] = { status: "failed", check_error: String(err) };
      renderCases();
      $("rawPane").textContent = String(err);
      setTab("raw");
      setHealth("fail", "出错");
      toast(String(err.message || err), "err");
    } finally {
      setBusy(false);
    }
  }

  let validatePollTimer = null;

  function setRunAllChrome(running) {
    const cancelBtn = $("btnCancelRunAll");
    if (cancelBtn) cancelBtn.hidden = !running;
    if ($("btnRunAll")) $("btnRunAll").disabled = !!running;
  }

  function stopValidatePoll() {
    if (validatePollTimer) {
      clearInterval(validatePollTimer);
      validatePollTimer = null;
    }
  }

  function startValidatePoll() {
    stopValidatePoll();
    validatePollTimer = setInterval(async () => {
      try {
        const r = await fetch("/api/validate/progress");
        const p = await r.json();
        if (!p || !p.running) return;
        const cur = Number(p.current) || 0;
        const total = Math.max(1, Number(p.total) || 1);
        const label =
          "全部单测 " +
          cur +
          "/" +
          total +
          (p.title ? " · " + p.title : p.op ? " · " + p.op : "");
        if (Ux && Ux.setTaskProgress) Ux.setTaskProgress(true, label, cur / total);
        setHealth("warn", cur + "/" + total);
      } catch (_) {}
    }, 450);
  }

  async function cancelRunAll() {
    try {
      await fetch("/api/validate/cancel", { method: "POST" });
      toast("已请求取消，当前步骤结束后停止", "warn");
      if (Ux && Ux.setTaskProgress)
        Ux.setTaskProgress(true, "正在取消全部单测…");
    } catch (err) {
      toast(String(err.message || err), "err");
    }
  }

  async function runAll() {
    setBusy(true);
    setRunAllChrome(true);
    setHealth("warn", "全部单测…");
    if (Ux && Ux.setTaskProgress)
      Ux.setTaskProgress(true, "正在跑全部单测…", 0.02);
    startValidatePoll();
    try {
      const r = await fetch("/api/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...target(),
          include_compare: true,
          include_shutdown: $("includeShutdown").checked,
        }),
      });
      const data = await r.json();
      if (!r.ok)
        throw new Error(
          typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)
        );
      const report = data.report || {};
      const cancelled = !!(data.cancelled || (report.context || {}).cancelled);
      resultsByOp = { ...(report.by_op || {}) };
      updateCtx(report.context);
      renderCases();
      $("vizPane").innerHTML = visualizePayload({
        summary: report.summary,
        coverage: report.coverage,
        context: report.context,
      });
      $("rawPane").textContent = JSON.stringify(
        {
          ok: report.ok,
          cancelled,
          summary: report.summary,
          coverage: report.coverage,
          context: report.context,
        },
        null,
        2
      );
      setTab("viz");
      if (cancelled) {
        setHealth("warn", "已取消");
        wf({ prepare: true, test: true }, "④ 全部单测已取消 · 可查看已跑结果");
        toast("全部单测已取消", "warn");
      } else {
        setHealth(report.ok ? "ok" : "fail", report.ok ? "全部通过" : "存在失败");
        wf(
          { prepare: true, test: true, report: true },
          report.ok ? "⑤ 全部通过 · 可勾验收" : "⑤ 有失败 · 可开「仅失败」筛选"
        );
        if (Ux && Ux.markAccept) {
          Ux.markAccept("test", true);
          Ux.markAccept("report", true);
        }
        toast(report.ok ? "全部单测通过" : "全部单测存在失败", report.ok ? "ok" : "warn");
      }
      const failKey = Object.keys(resultsByOp).find(
        (k) => resultsByOp[k] && resultsByOp[k].status === "failed"
      );
      if (failKey) {
        if ($("apiFailOnly")) {
          $("apiFailOnly").checked = true;
          renderCases();
        }
        selectCase(failKey).catch(function () {});
      }
    } catch (err) {
      setHealth("fail", "出错");
      $("rawPane").textContent = String(err);
      setTab("raw");
      toast(String(err.message || err), "err");
    } finally {
      stopValidatePoll();
      setRunAllChrome(false);
      if (Ux && Ux.setTaskProgress) Ux.setTaskProgress(false);
      setBusy(false);
    }
  }

  function setMidTab(name) {
    midTab = name === "apis" ? "apis" : "recipes";
    document.querySelectorAll(".mid-tabs .tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.midTab === midTab);
    });
    if ($("apisMode")) $("apisMode").classList.toggle("hidden", midTab !== "apis");
    if ($("recipesMode"))
      $("recipesMode").classList.toggle("hidden", midTab !== "recipes");
    persistTargetPrefs();
    if (midTab === "recipes") {
      wf({ test: true }, "④ 功能组合：R1→R3→R4 · 逐步或一键");
      renderRecipePanel();
      syncRecipeLiveWarn();
    } else {
      wf({ test: true }, "④ 单接口调试 · 需要时回功能组合做验收");
    }
  }

  function currentRecipe() {
    if (!Recipes || !Recipes.getRecipe) return null;
    return Recipes.getRecipe(recipeId) || Recipes.getRecipe((Recipes.listRecipes()[0] || {}).id);
  }

  function initRecipeSelect() {
    const sel = $("recipeSelect");
    if (!sel || !Recipes || !Recipes.listRecipes) return;
    const items = Recipes.listRecipes();
    sel.innerHTML = items
      .map((r) => {
        const badge = r.badge ? "[" + r.badge + "] " : "";
        const n = r.n_steps != null ? " · " + r.n_steps + " 步" : "";
        return (
          `<option value="${escapeHtml(r.id)}">${escapeHtml(
            badge + r.title + n
          )}</option>`
        );
      })
      .join("");
    if (!recipeId && items[0]) recipeId = items[0].id;
    if (recipeId && !items.some((r) => r.id === recipeId)) {
      recipeId = items[0] ? items[0].id : null;
    }
    if (recipeId) sel.value = recipeId;
    renderRecipePanel();
    syncRecipeLiveWarn();
  }

  async function preflightRecipeRun(recipe) {
    const issues = [];
    const base = target().base_url;
    if (!base) issues.push("未填写 Planner Base URL");
    try {
      const r = await fetch("/api/proxy-target", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target()),
      });
      if (!r.ok) issues.push("无法同步目标地址到本机代理");
    } catch (_) {
      issues.push("本机控制台代理不可达");
    }
    if (!cases || !cases.length) {
      issues.push("尚未加载接口清单（请先点「加载清单」）");
    }
    const live = $("recipeLive") && $("recipeLive").checked;
    if (live && !robotIpValue()) {
      issues.push("已勾选真机执行，但未填写控箱 IP");
    }
    if (recipe && recipe.profileHint && $("profileId")) {
      const cur = $("profileId").value;
      if (cur && cur !== recipe.profileHint) {
        issues.push(
          "当前构型为 " + cur + "，本组合建议 " + recipe.profileHint + "（将自动切换）"
        );
      }
    }
    const blocking = issues.filter((x) => !/建议/.test(x) && !/将自动切换/.test(x));
    if (blocking.length) {
      toast(blocking[0], "err");
      return false;
    }
    if (issues.length) toast(issues[0], "warn");
    return true;
  }

  function recipeOpts() {
    return {
      base_url: target().base_url,
      timeout_s: target().timeout_s,
      live: !!($("recipeLive") && $("recipeLive").checked),
      robot_ip: robotIpValue(),
    };
  }

  function ensureRecipeParamBucket() {
    const rid = recipeId || "default";
    if (!recipeParamsStore[rid]) recipeParamsStore[rid] = {};
    if (!recipeParamMode[rid]) recipeParamMode[rid] = {};
    if (!recipeParamOpen[rid]) recipeParamOpen[rid] = {};
    // Drop stale form cache when recipe author bumps paramsVersion.
    const recipe = currentRecipe();
    const ver = recipe && recipe.paramsVersion;
    if (ver && recipeParamsStore[rid].__paramsVersion !== ver) {
      recipeParamsStore[rid] = { __paramsVersion: ver };
    }
    return rid;
  }

  function radToDeg6(q) {
    if (!Array.isArray(q)) return [];
    return q.slice(0, 6).map(function (x) {
      const d = (Number(x) * 180) / Math.PI;
      return Math.round(d * 1000) / 1000;
    });
  }

  function degToRad6(q) {
    if (!Array.isArray(q) || q.length < 6) {
      throw new Error("需要 6 个关节角（度）");
    }
    return q.slice(0, 6).map(function (x) {
      return (Number(x) * Math.PI) / 180;
    });
  }

  function nextActionableStepId(recipe) {
    const steps = (recipe && recipe.steps) || [];
    for (let i = 0; i < steps.length; i++) {
      const st = (recipeStepStatus[steps[i].id] || {}).status || "idle";
      if (st === "idle" || st === "failed" || st === "running") return steps[i].id;
    }
    return steps.length ? steps[steps.length - 1].id : null;
  }

  function stripNullishDeep(obj) {
    if (obj == null || typeof obj !== "object" || Array.isArray(obj)) return obj;
    const out = {};
    Object.keys(obj).forEach((k) => {
      const v = obj[k];
      if (v === null || v === undefined || v === "") return;
      if (typeof v === "object" && !Array.isArray(v)) {
        const nested = stripNullishDeep(v);
        if (nested && Object.keys(nested).length) out[k] = nested;
      } else out[k] = v;
    });
    return out;
  }

  function getStepParamObj(step) {
    const rid = ensureRecipeParamBucket();
    const opts = recipeOpts();
    if (!Recipes || !Recipes.resolveParams) {
      return step.defaults
        ? typeof step.defaults === "function"
          ? step.defaults(recipeCtx, opts)
          : JSON.parse(JSON.stringify(step.defaults))
        : {};
    }
    if (!recipeParamsStore[rid][step.id]) {
      recipeParamsStore[rid][step.id] = Recipes.resolveParams(
        step,
        recipeCtx,
        opts,
        null
      );
    }
    return recipeParamsStore[rid][step.id];
  }

  function setStepParamObj(stepId, obj) {
    const rid = ensureRecipeParamBucket();
    recipeParamsStore[rid][stepId] = obj;
    if (stepId === "g4_bench") syncG4FollowersFromBench({ rerender: true });
  }

  const G4_SHARED_PARAM_KEYS = [
    "scene_ids",
    "n_repeats",
    "timeout_s",
    "check_executable",
    "profile_id",
  ];
  let _g4FollowerRerenderTimer = null;

  /** Copy G4 shared fields from ② into ③/④ store (+ optional live form refresh). */
  function syncG4FollowersFromBench(opts) {
    opts = opts || {};
    const recipe = currentRecipe();
    if (!recipe || recipe.id !== "ec616_gplus_g4") return;
    const rid = ensureRecipeParamBucket();
    const bench = recipeParamsStore[rid].g4_bench;
    if (!bench || typeof bench !== "object") return;
    const src = bench.params || {};
    recipeCtx.g4_scene_ids = src.scene_ids;
    recipeCtx.g4_n_repeats = src.n_repeats;
    recipeCtx.g4_timeout_s = src.timeout_s;
    recipeCtx.g4_check_executable = src.check_executable;
    recipeCtx.g4_profile_id = src.profile_id;
    ["g4_reject", "g4_pass_again"].forEach(function (sid) {
      const step = (recipe.steps || []).find(function (s) {
        return s.id === sid;
      });
      if (!step) return;
      let dest = recipeParamsStore[rid][sid];
      if (!dest) {
        dest = Recipes
          ? Recipes.resolveParams(step, recipeCtx, recipeOpts(), null)
          : {};
        recipeParamsStore[rid][sid] = dest;
      }
      if (!dest.params) dest.params = {};
      G4_SHARED_PARAM_KEYS.forEach(function (k) {
        if (src[k] === undefined) return;
        try {
          dest.params[k] = JSON.parse(JSON.stringify(src[k]));
        } catch (e) {
          dest.params[k] = src[k];
        }
      });
    });
    if (!opts.rerender) return;
    if (_g4FollowerRerenderTimer) clearTimeout(_g4FollowerRerenderTimer);
    _g4FollowerRerenderTimer = setTimeout(function () {
      _g4FollowerRerenderTimer = null;
      rerenderG4FollowerEditors();
    }, 80);
  }

  function rerenderG4FollowerEditors() {
    const host = $("recipeSteps");
    const recipe = currentRecipe();
    if (!host || !recipe) return;
    ["g4_reject", "g4_pass_again"].forEach(function (sid) {
      const step = (recipe.steps || []).find(function (s) {
        return s.id === sid;
      });
      const row = host.querySelector(
        '.recipe-step[data-step-id="' + sid + '"]'
      );
      if (!step || !row) return;
      const paramHost = row.querySelector(".recipe-param-host");
      if (paramHost) renderStepParamEditor(step, paramHost);
    });
  }

  /** Fresh defaults (ctx-aware) + non-nullish user edits → request body. */
  function effectiveStepBody(step) {
    const opts = recipeOpts();
    const rid = ensureRecipeParamBucket();
    const stored = recipeParamsStore[rid][step.id];
    if (!Recipes || !Recipes.resolveParams) {
      return stored || getStepParamObj(step);
    }
    return Recipes.resolveParams(
      step,
      recipeCtx,
      opts,
      stored ? stripNullishDeep(stored) : null
    );
  }

  function refreshStepParamsFromDefaults(step) {
    if (!Recipes || !Recipes.resolveParams) return;
    const rid = ensureRecipeParamBucket();
    recipeParamsStore[rid][step.id] = Recipes.resolveParams(
      step,
      recipeCtx,
      recipeOpts(),
      null
    );
  }

  /** After a step fills ctx (commands etc.), refresh pending steps' editors. */
  function refreshPendingStepParams() {
    const recipe = currentRecipe();
    if (!recipe || !Recipes || !Recipes.resolveParams) return;
    const rid = ensureRecipeParamBucket();
    (recipe.steps || []).forEach((step) => {
      const st = recipeStepStatus[step.id];
      if (st && (st.status === "passed" || st.status === "running")) return;
      if (typeof step.defaults !== "function") return;
      const prev = recipeParamsStore[rid][step.id];
      recipeParamsStore[rid][step.id] = Recipes.resolveParams(
        step,
        recipeCtx,
        recipeOpts(),
        prev ? stripNullishDeep(prev) : null
      );
    });
  }

  function flushRecipeRawEditor(stepId) {
    const ta = document.querySelector(
      '.recipe-param-json[data-step-id="' + stepId + '"]'
    );
    if (!ta) return true;
    const rawWrap = ta.closest(".recipe-param-raw");
    if (rawWrap && rawWrap.hidden) return true;
    try {
      const parsed = JSON.parse(ta.value || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Root must be a JSON object");
      }
      setStepParamObj(stepId, parsed);
      ta.classList.remove("is-bad");
      return true;
    } catch (err) {
      ta.classList.add("is-bad");
      toast("本步 Raw JSON 无效: " + (err.message || err), "err");
      return false;
    }
  }

  function resetRecipeSteps() {
    recipeCtx = {};
    recipeStepStatus = {};
    recipeResults = {};
    selectedRecipeStep = null;
    if (recipeId) {
      recipeParamsStore[recipeId] = {};
      recipeParamMode[recipeId] = {};
      recipeParamOpen[recipeId] = {};
    }
    renderRecipePanel();
    $("vizPane").innerHTML =
      '<div class="empty-state"><div class="empty-title">功能组合已重置</div><p class="empty-desc">逐步执行或一键跑完；展开步骤可改表单 / Raw JSON。</p></div>';
    $("rawPane").textContent = "尚无结果。";
    setHealth("warn", "组合已重置");
  }

  function patchRecipeStepStatus() {
    const host = $("recipeSteps");
    if (!host) return false;
    let any = false;
    host.querySelectorAll(".recipe-step[data-step-id]").forEach((row) => {
      const id = row.getAttribute("data-step-id");
      const st = recipeStepStatus[id] || { status: "idle" };
      any = true;
      const recipe = currentRecipe();
      const step = ((recipe && recipe.steps) || []).find(function (s) {
        return s.id === id;
      });
      const willSkip =
        st.status !== "passed" &&
        st.status !== "failed" &&
        st.status !== "running" &&
        st.status !== "skipped" &&
        recipeStepShouldSkip(step);
      row.classList.toggle("is-done", st.status === "passed");
      row.classList.toggle("is-fail", st.status === "failed");
      row.classList.toggle("is-run", st.status === "running");
      row.classList.toggle(
        "is-skip",
        st.status === "skipped" || willSkip
      );
      row.classList.toggle("is-selected", selectedRecipeStep === id);
      const statusEl = row.querySelector(".recipe-step-status");
      if (statusEl) {
        statusEl.textContent =
          st.status === "passed"
            ? "通过"
            : st.status === "failed"
              ? "失败"
              : st.status === "running"
                ? "执行中…"
                : st.status === "skipped" || willSkip
                  ? "将跳过"
                  : "待执行";
      }
      const viewBtn = row.querySelector("[data-recipe-view]");
      if (viewBtn) viewBtn.disabled = !recipeResults[id];
    });
    updateRecipeProgress();
    return any;
  }

  function renderStepParamEditor(step, hostEl) {
    const fields = step.fields || [];
    const isGet = step.localMethod === "GET";
    if (isGet && (!fields || !fields.length)) {
      hostEl.innerHTML =
        '<p class="muted recipe-param-empty">本步无请求体（GET）。</p>';
      return;
    }
    // Opening ③/④: pull latest scene/repeats from ② before painting.
    if (step.id === "g4_reject" || step.id === "g4_pass_again") {
      syncG4FollowersFromBench({ rerender: false });
    }
    const rid = ensureRecipeParamBucket();
    const mode = recipeParamMode[rid][step.id] || "form";
    let params = getStepParamObj(step);
    const wrap = document.createElement("div");
    wrap.className = "recipe-params";
    wrap.dataset.stepId = step.id;
    wrap.innerHTML = `
      <div class="recipe-param-tabs">
        <button type="button" class="tab compact ${
          mode === "form" ? "active" : ""
        }" data-rpm="form">表单</button>
        <button type="button" class="tab compact ${
          mode === "raw" ? "active" : ""
        }" data-rpm="raw">Raw JSON</button>
        <button type="button" class="btn ghost compact json-copy-btn" data-rpm-copy title="复制本步 Raw JSON">复制</button>
        <button type="button" class="btn ghost compact" data-rpm-reset title="恢复本步默认参数">恢复默认</button>
      </div>
      <div class="recipe-param-form" ${mode === "form" ? "" : "hidden"}></div>
      <div class="recipe-param-raw" ${mode === "raw" ? "" : "hidden"}>
        <textarea class="recipe-param-json" data-step-id="${escapeHtml(
          step.id
        )}" spellcheck="false" rows="8"></textarea>
        <p class="muted recipe-param-hint">直接编辑本步请求 JSON；与表单双向同步。空值/null 在执行时回退到上下文默认（如 export 的 commands）。</p>
      </div>`;
    hostEl.appendChild(wrap);

    const formHost = wrap.querySelector(".recipe-param-form");
    const rawHost = wrap.querySelector(".recipe-param-raw");
    const ta = wrap.querySelector(".recipe-param-json");

    function syncRawFromObj() {
      ta.value = JSON.stringify(params, null, 2);
    }

    function applyRawToObj() {
      try {
        const parsed = JSON.parse(ta.value || "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Root must be a JSON object");
        }
        params = parsed;
        setStepParamObj(step.id, params);
        rebuildForm();
        ta.classList.remove("is-bad");
      } catch (err) {
        ta.classList.add("is-bad");
        toast("JSON 无效: " + (err.message || err), "err");
      }
    }

    function fieldVisible(f) {
      const vw = f && f.visibleWhen;
      if (!vw || !vw.key) return true;
      const cur = Recipes.getByPath(params, vw.key);
      const s = cur == null ? "" : String(cur);
      if (vw.equals != null) return s === String(vw.equals);
      if (vw.notEquals != null) return s !== String(vw.notEquals);
      if (Array.isArray(vw.in))
        return vw.in.map(String).indexOf(s) >= 0;
      if (Array.isArray(vw.notIn))
        return vw.notIn.map(String).indexOf(s) < 0;
      return true;
    }

    function fieldHint(f) {
      if (f.hintByValue && typeof f.hintByValue === "object") {
        const cur = Recipes.getByPath(params, f.key);
        const h = f.hintByValue[cur == null ? "" : String(cur)];
        if (h) return h;
      }
      return f.hint || "";
    }

    /** G5: switching to manual seeds teach-point template from qs. */
    function seedG5ManualPointsIfNeeded() {
      if (String(params.mode || "") !== "manual") return;
      if (Array.isArray(params.points) && params.points.length) return;
      const qs = Array.isArray(params.qs) ? params.qs : [];
      if (!qs.length) {
        params.points = [
          {
            id: "p0",
            label: "示教点0",
            q: [0, 0, 0, 0, 0, 0],
            measured_flange: { xyz: [0, 0, 0] },
            measured_tcp: { xyz: [0, 0, 0] },
          },
        ];
        return;
      }
      params.points = qs.map(function (s, i) {
        return {
          id: String((s && s.id) || "p" + i),
          label: (s && (s.label || s.id)) || "p" + i,
          q: s && Array.isArray(s.q) ? s.q.slice() : [0, 0, 0, 0, 0, 0],
          measured_flange: { xyz: [0, 0, 0] },
          measured_tcp: { xyz: [0, 0, 0] },
        };
      });
    }

    function _numOr0(v) {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    }

    function _readVec3(inputs) {
      return [
        _numOr0(inputs[0].value),
        _numOr0(inputs[1].value),
        _numOr0(inputs[2].value),
      ];
    }

    function _makeVec3(axisLabels, values, step) {
      const wrap = document.createElement("div");
      wrap.className = "recipe-vec3";
      const inputs = [];
      for (let i = 0; i < 3; i++) {
        const cell = document.createElement("label");
        cell.className = "recipe-vec3-cell";
        const ax = document.createElement("span");
        ax.className = "muted";
        ax.textContent = axisLabels[i];
        const inp = document.createElement("input");
        inp.type = "number";
        inp.step = step || "any";
        inp.className = "recipe-field-input";
        const v = values && values[i];
        inp.value = v == null || v === "" ? "" : String(v);
        cell.appendChild(ax);
        cell.appendChild(inp);
        wrap.appendChild(cell);
        inputs.push(inp);
      }
      return { wrap: wrap, inputs: inputs };
    }

    function _poseObj(raw) {
      if (!raw || typeof raw !== "object") return { xyz: [0, 0, 0], rpy: null };
      const xyz = Array.isArray(raw.xyz) ? raw.xyz.slice(0, 3) : [0, 0, 0];
      while (xyz.length < 3) xyz.push(0);
      const rpy =
        Array.isArray(raw.rpy) && raw.rpy.length >= 3 ? raw.rpy.slice(0, 3) : null;
      return { xyz: xyz, rpy: rpy };
    }

    function _bindVecCommit(inputs, fn) {
      inputs.forEach(function (inp) {
        inp.addEventListener("change", fn);
        inp.addEventListener("input", fn);
      });
    }

    /** Structured TCP editor: null = use profile tool; else {enabled, pose}. */
    function buildTcpFieldEditor(f, cur) {
      const root = document.createElement("div");
      root.className = "recipe-struct tcp-editor";

      const sel = document.createElement("select");
      sel.className = "recipe-field-input";
      [
        { v: "profile", t: "用构型 tool（推荐）" },
        { v: "custom", t: "自定义 TCP" },
      ].forEach(function (o) {
        const opt = document.createElement("option");
        opt.value = o.v;
        opt.textContent = o.t;
        sel.appendChild(opt);
      });
      const isCustom = cur != null && typeof cur === "object";
      sel.value = isCustom ? "custom" : "profile";
      root.appendChild(sel);

      const customHost = document.createElement("div");
      customHost.className = "recipe-struct-body";
      customHost.hidden = !isCustom;

      const enLab = document.createElement("label");
      enLab.className = "recipe-inline-check";
      const en = document.createElement("input");
      en.type = "checkbox";
      en.checked = isCustom ? cur.enabled !== false : true;
      enLab.appendChild(en);
      enLab.appendChild(document.createTextNode(" 启用工具 TCP"));
      customHost.appendChild(enLab);

      const pose = (isCustom && cur.pose) || {
        xyz: [0, 0, 0.09],
        rpy: [0, 0, 0],
      };
      const xyzCap = document.createElement("div");
      xyzCap.className = "recipe-sublabel";
      xyzCap.textContent = "相对法兰 xyz (m)";
      customHost.appendChild(xyzCap);
      const xyz = _makeVec3(
        ["X", "Y", "Z"],
        pose.xyz || [0, 0, 0.09],
        "0.001"
      );
      customHost.appendChild(xyz.wrap);

      const rpyCap = document.createElement("div");
      rpyCap.className = "recipe-sublabel";
      rpyCap.textContent = "相对法兰 rpy (rad)";
      customHost.appendChild(rpyCap);
      const rpy = _makeVec3(
        ["R", "P", "Y"],
        pose.rpy || [0, 0, 0],
        "0.01"
      );
      customHost.appendChild(rpy.wrap);
      root.appendChild(customHost);

      function commit() {
        if (sel.value === "profile") {
          Recipes.setByPath(params, f.key, null);
        } else {
          Recipes.setByPath(params, f.key, {
            enabled: !!en.checked,
            pose: {
              xyz: _readVec3(xyz.inputs),
              rpy: _readVec3(rpy.inputs),
            },
          });
        }
        customHost.hidden = sel.value !== "custom";
        setStepParamObj(step.id, params);
        syncRawFromObj();
      }
      sel.addEventListener("change", commit);
      en.addEventListener("change", commit);
      _bindVecCommit(xyz.inputs.concat(rpy.inputs), commit);
      return root;
    }

    /** Teach-point cards: id / q / measured_flange / measured_tcp. */
    function buildG5PointsEditor(f, cur) {
      const root = document.createElement("div");
      root.className = "recipe-struct g5-points-editor";
      let points = Array.isArray(cur)
        ? JSON.parse(JSON.stringify(cur))
        : [];

      function commitList(list, rerender) {
        points = list;
        Recipes.setByPath(params, f.key, points);
        setStepParamObj(step.id, params);
        syncRawFromObj();
        if (rerender) paint();
      }

      function paint() {
        root.innerHTML = "";
        if (!points.length) {
          const empty = document.createElement("p");
          empty.className = "muted recipe-param-empty";
          empty.textContent = "尚无示教点，点下方「添加示教点」。";
          root.appendChild(empty);
        }
        points.forEach(function (p, idx) {
          if (!p || typeof p !== "object") p = {};
          const card = document.createElement("div");
          card.className = "g5-point-card";

          const head = document.createElement("div");
          head.className = "g5-point-head";
          const title = document.createElement("strong");
          title.textContent = "点 " + (idx + 1);
          head.appendChild(title);
          const rm = document.createElement("button");
          rm.type = "button";
          rm.className = "btn ghost compact";
          rm.textContent = "删除";
          rm.addEventListener("click", function (ev) {
            ev.preventDefault();
            const next = points.slice();
            next.splice(idx, 1);
            commitList(next, true);
          });
          head.appendChild(rm);
          card.appendChild(head);

          const idRow = document.createElement("div");
          idRow.className = "recipe-struct-grid2";
          function textCell(label, key, val) {
            const lab = document.createElement("label");
            lab.className = "recipe-vec3-cell";
            const cap = document.createElement("span");
            cap.className = "muted";
            cap.textContent = label;
            const inp = document.createElement("input");
            inp.type = "text";
            inp.className = "recipe-field-input";
            inp.value = val == null ? "" : String(val);
            inp.addEventListener("change", function () {
              const next = JSON.parse(JSON.stringify(points));
              next[idx][key] = inp.value;
              commitList(next, false);
            });
            lab.appendChild(cap);
            lab.appendChild(inp);
            return lab;
          }
          idRow.appendChild(textCell("id", "id", p.id || "p" + idx));
          idRow.appendChild(
            textCell("标签", "label", p.label || p.id || "")
          );
          card.appendChild(idRow);

          const qCapRow = document.createElement("div");
          qCapRow.className = "recipe-field-label-row";
          const qCap = document.createElement("span");
          qCap.className = "recipe-sublabel";
          qCap.textContent = "关节 q (rad×6)";
          qCapRow.appendChild(qCap);
          const syncBtn = document.createElement("button");
          syncBtn.type = "button";
          syncBtn.className = "btn ghost compact btn-sync-joints";
          syncBtn.textContent = "同步";
          syncBtn.title = "从已连接机械臂读当前关节角";
          qCapRow.appendChild(syncBtn);
          card.appendChild(qCapRow);

          const q0 = Array.isArray(p.q) ? p.q.slice(0, 6) : [0, 0, 0, 0, 0, 0];
          while (q0.length < 6) q0.push(0);
          const qWrap = document.createElement("div");
          qWrap.className = "recipe-vec6";
          const qInputs = [];
          for (let j = 0; j < 6; j++) {
            const cell = document.createElement("label");
            cell.className = "recipe-vec3-cell";
            const ax = document.createElement("span");
            ax.className = "muted";
            ax.textContent = "J" + (j + 1);
            const inp = document.createElement("input");
            inp.type = "number";
            inp.step = "0.001";
            inp.className = "recipe-field-input";
            inp.value = String(q0[j]);
            cell.appendChild(ax);
            cell.appendChild(inp);
            qWrap.appendChild(cell);
            qInputs.push(inp);
          }
          card.appendChild(qWrap);

          function writeQ(arr) {
            const next = JSON.parse(JSON.stringify(points));
            next[idx].q = arr.map(Number);
            qInputs.forEach(function (inp, j) {
              inp.value = String(arr[j]);
            });
            commitList(next, false);
          }
          _bindVecCommit(qInputs, function () {
            writeQ(qInputs.map(function (inp) {
              return _numOr0(inp.value);
            }));
          });
          syncBtn.addEventListener("click", async function (ev) {
            ev.preventDefault();
            syncBtn.disabled = true;
            try {
              const got = await fetchCurrentJointsRad();
              writeQ(got.q.slice(0, 6));
              toast("点 " + (idx + 1) + " 关节已同步", "ok");
            } catch (err) {
              toast(String(err.message || err), "err");
            } finally {
              syncBtn.disabled = false;
            }
          });

          function poseBlock(title, key, optionalEmpty) {
            const block = document.createElement("div");
            block.className = "g5-pose-block";
            const fl = _poseObj(p[key]);
            const capRow = document.createElement("div");
            capRow.className = "recipe-field-label-row";
            const cap = document.createElement("span");
            cap.className = "recipe-sublabel";
            cap.textContent = title;
            capRow.appendChild(cap);
            const rpyLab = document.createElement("label");
            rpyLab.className = "recipe-inline-check";
            const rpyCk = document.createElement("input");
            rpyCk.type = "checkbox";
            rpyCk.checked = !!fl.rpy;
            rpyLab.appendChild(rpyCk);
            rpyLab.appendChild(document.createTextNode(" 含 rpy"));
            capRow.appendChild(rpyLab);
            block.appendChild(capRow);

            const xyz = _makeVec3(["X", "Y", "Z"], fl.xyz, "0.001");
            block.appendChild(xyz.wrap);
            const rpyHost = document.createElement("div");
            const rpy = _makeVec3(
              ["R", "P", "Y"],
              fl.rpy || [0, 0, 0],
              "0.01"
            );
            rpyHost.appendChild(rpy.wrap);
            rpyHost.hidden = !rpyCk.checked;
            block.appendChild(rpyHost);

            function commitPose() {
              const next = JSON.parse(JSON.stringify(points));
              const xyzVals = _readVec3(xyz.inputs);
              const allBlank = xyz.inputs.every(function (inp) {
                return String(inp.value).trim() === "";
              });
              if (optionalEmpty && allBlank) {
                delete next[idx][key];
              } else {
                const pose = { xyz: xyzVals };
                if (rpyCk.checked) pose.rpy = _readVec3(rpy.inputs);
                next[idx][key] = pose;
              }
              rpyHost.hidden = !rpyCk.checked;
              commitList(next, false);
            }
            rpyCk.addEventListener("change", commitPose);
            _bindVecCommit(xyz.inputs.concat(rpy.inputs), commitPose);
            return block;
          }

          card.appendChild(
            poseBlock("实测法兰 measured_flange (m)", "measured_flange", false)
          );
          card.appendChild(
            poseBlock(
              "实测 TCP measured_tcp (m，无工具可留空)",
              "measured_tcp",
              true
            )
          );
          root.appendChild(card);
        });

        const addRow = document.createElement("div");
        addRow.className = "recipe-field-presets";
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "btn ghost compact";
        addBtn.textContent = "添加示教点";
        addBtn.addEventListener("click", function (ev) {
          ev.preventDefault();
          const next = points.slice();
          const n = next.length;
          next.push({
            id: "teach" + (n + 1),
            label: "示教点" + (n + 1),
            q: [0, 0, 0, 0, 0, 0],
            measured_flange: { xyz: [0, 0, 0] },
            measured_tcp: { xyz: [0, 0, 0] },
          });
          commitList(next, true);
        });
        addRow.appendChild(addBtn);
        root.appendChild(addRow);
      }

      paint();
      return root;
    }

    function rebuildForm() {
      formHost.innerHTML = "";
      if (!fields.length) {
        formHost.innerHTML =
          '<p class="muted">无表单字段定义，请用 Raw JSON 编辑完整请求体。</p>';
        return;
      }
      fields.forEach((f) => {
        if (!fieldVisible(f)) return;
        const lab = document.createElement("label");
        lab.className = "recipe-field";
        const title = document.createElement("span");
        title.className = "recipe-field-label";
        title.textContent = f.label || f.key;
        const allowJointSync = isJointSyncField(f);
        if (allowJointSync) {
          const row = document.createElement("div");
          row.className = "recipe-field-label-row";
          row.appendChild(title);
          const syncBtn = document.createElement("button");
          syncBtn.type = "button";
          syncBtn.className = "btn ghost compact btn-sync-joints";
          syncBtn.textContent = "同步";
          syncBtn.title = "从已连接机械臂读取当前关节角写入本字段";
          syncBtn.addEventListener("click", async (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            syncBtn.disabled = true;
            try {
              const got = await fetchCurrentJointsRad();
              const q = got.q.slice(0, 6);
              Recipes.setByPath(params, f.key, q);
              setStepParamObj(step.id, params);
              const taField = lab.querySelector("textarea.recipe-field-input");
              if (taField) {
                taField.value = JSON.stringify(
                  f.type === "joints_deg" ? radToDeg6(q) : q,
                  null,
                  2
                );
                taField.classList.remove("is-bad");
              }
              syncRawFromObj();
              toast(
                (f.label || f.key) +
                  (f.type === "joints_deg" ? " 已同步（显示为度）" : " 已同步当前 joints"),
                "ok"
              );
            } catch (err) {
              toast(String(err.message || err), "err");
            } finally {
              syncBtn.disabled = false;
            }
          });
          row.appendChild(syncBtn);
          lab.appendChild(row);
        } else {
          lab.appendChild(title);
        }
        const cur = Recipes.getByPath(params, f.key);
        let input;
        if (f.type === "boolean") {
          input = document.createElement("input");
          input.type = "checkbox";
          input.checked = !!cur;
          input.addEventListener("change", () => {
            Recipes.setByPath(params, f.key, input.checked);
            setStepParamObj(step.id, params);
            syncRawFromObj();
          });
        } else if (f.type === "select") {
          input = document.createElement("select");
          const optTitles =
            f.optionTitles && typeof f.optionTitles === "object"
              ? f.optionTitles
              : null;
          const optLabels =
            f.optionLabels && typeof f.optionLabels === "object"
              ? f.optionLabels
              : null;
          const applySelectTitle = function (val) {
            if (optTitles && optTitles[val]) {
              input.title = String(optTitles[val]);
              return;
            }
            if (f.title) {
              input.title = String(f.title);
              return;
            }
            if (f.hint) input.title = String(f.hint);
          };
          (f.options || []).forEach((opt) => {
            const o = document.createElement("option");
            o.value = opt;
            o.textContent =
              optLabels && optLabels[opt] != null
                ? String(optLabels[opt])
                : opt;
            if (optTitles && optTitles[opt]) o.title = String(optTitles[opt]);
            if (String(cur) === String(opt)) o.selected = true;
            input.appendChild(o);
          });
          if (cur != null && !(f.options || []).includes(String(cur))) {
            const o = document.createElement("option");
            o.value = String(cur);
            o.textContent =
              optLabels && optLabels[cur] != null
                ? String(optLabels[cur])
                : String(cur);
            o.selected = true;
            input.appendChild(o);
          }
          applySelectTitle(cur != null ? String(cur) : input.value);
          if (f.title) title.title = String(f.title);
          input.addEventListener("change", () => {
            Recipes.setByPath(params, f.key, input.value);
            applySelectTitle(input.value);
            if (f.key === "mode") {
              seedG5ManualPointsIfNeeded();
              if (step.id === "g5_prepare_ok") {
                recipeCtx.g5_mode = String(input.value || "");
              }
            }
            if (
              f.key === "intensity" &&
              step.id === "g11_excitation" &&
              typeof Recipes.applyG11Intensity === "function"
            ) {
              Recipes.applyG11Intensity(params, input.value);
            }
            setStepParamObj(step.id, params);
            // Mode (and similar) may toggle sibling field visibility.
            if (f.rebuildOnChange !== false) rebuildForm();
            else syncRawFromObj();
            if (f.key === "mode" && step.id === "g5_prepare_ok") {
              patchRecipeStepStatus();
            }
          });
        } else if (f.type === "multiselect") {
          // Multi-select dropdown; empty selection → [] (G4: 空=全 catalog).
          const selected = (function normalizeMulti(v) {
            if (v == null || v === "") return [];
            if (Array.isArray(v))
              return v.map(String).map(function (s) {
                return s.trim();
              }).filter(Boolean);
            return String(v)
              .split(/[,;]/)
              .map(function (s) {
                return s.trim();
              })
              .filter(Boolean);
          })(cur);
          const optList = (f.options || []).map(String);
          selected.forEach(function (s) {
            if (s && optList.indexOf(s) < 0) optList.push(s);
          });
          input = document.createElement("select");
          input.multiple = true;
          input.size = Math.max(
            3,
            Math.min(optList.length || 3, f.size != null ? Number(f.size) : 6)
          );
          optList.forEach(function (opt) {
            const o = document.createElement("option");
            o.value = opt;
            o.textContent = opt;
            o.selected = selected.indexOf(opt) >= 0;
            input.appendChild(o);
          });
          input.addEventListener("change", () => {
            const vals = Array.from(input.selectedOptions).map(function (o) {
              return o.value;
            });
            Recipes.setByPath(params, f.key, vals);
            setStepParamObj(step.id, params);
            syncRawFromObj();
          });
        } else if (f.type === "joints_deg") {
          // Edit degrees in the form; persist radians in the request body.
          input = document.createElement("textarea");
          input.rows = 2;
          input.spellcheck = false;
          input.placeholder = "[J1°, J2°, J3°, J4°, J5°, J6°]";
          input.value =
            cur === undefined || cur === null
              ? ""
              : JSON.stringify(radToDeg6(cur));
          input.addEventListener("change", () => {
            const raw = input.value.trim();
            if (!raw) {
              Recipes.setByPath(params, f.key, null);
            } else {
              try {
                const deg = JSON.parse(raw);
                const rad = degToRad6(deg);
                Recipes.setByPath(params, f.key, rad);
                input.value = JSON.stringify(radToDeg6(rad));
                input.classList.remove("is-bad");
              } catch (e) {
                input.classList.add("is-bad");
                toast(
                  (f.label || f.key) + " 无效：" + (e.message || "需要 6 个角度"),
                  "err"
                );
                return;
              }
            }
            setStepParamObj(step.id, params);
            syncRawFromObj();
          });
        } else if (f.type === "tcp") {
          input = buildTcpFieldEditor(f, cur);
        } else if (f.type === "g5_points") {
          input = buildG5PointsEditor(f, cur);
        } else if (f.type === "json") {
          input = document.createElement("textarea");
          input.rows = 3;
          input.spellcheck = false;
          input.value =
            cur === undefined ? "" : JSON.stringify(cur, null, 2);
          input.addEventListener("change", () => {
            const raw = input.value.trim();
            if (!raw) {
              Recipes.setByPath(params, f.key, null);
            } else {
              try {
                Recipes.setByPath(params, f.key, JSON.parse(raw));
                input.classList.remove("is-bad");
              } catch (e) {
                input.classList.add("is-bad");
                toast(f.label + " JSON 无效", "err");
                return;
              }
            }
            setStepParamObj(step.id, params);
            syncRawFromObj();
          });
        } else if (f.type === "number") {
          input = document.createElement("input");
          input.type = "number";
          input.step = f.step != null ? String(f.step) : "any";
          if (f.min != null) input.min = String(f.min);
          if (f.max != null) input.max = String(f.max);
          if (f.placeholder) input.placeholder = String(f.placeholder);
          input.value = cur == null || cur === "" ? "" : String(cur);
          const commitNumber = () => {
            const v = input.value.trim();
            if (v === "") Recipes.setByPath(params, f.key, null);
            else Recipes.setByPath(params, f.key, Number(v));
            setStepParamObj(step.id, params);
            syncRawFromObj();
          };
          // `input` so value sticks even if user clicks 一键执行 before blur.
          input.addEventListener("input", commitNumber);
          input.addEventListener("change", commitNumber);
        } else {
          input = document.createElement("input");
          input.type = "text";
          input.value = cur == null ? "" : String(cur);
          if (f.placeholder) input.placeholder = String(f.placeholder);
          input.addEventListener("change", () => {
            Recipes.setByPath(params, f.key, input.value);
            setStepParamObj(step.id, params);
            syncRawFromObj();
          });
        }
        if (f.type === "tcp" || f.type === "g5_points") {
          input.classList.add("recipe-field-struct");
        } else {
          input.classList.add("recipe-field-input");
        }
        lab.appendChild(input);
        if (Array.isArray(f.presets) && f.presets.length) {
          const presetRow = document.createElement("div");
          presetRow.className = "recipe-field-presets";
          f.presets.forEach(function (p) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "btn ghost compact";
            b.textContent = p.label || "预设";
            b.addEventListener("click", function (ev) {
              ev.preventDefault();
              let val = typeof p.value === "function" ? p.value(params) : p.value;
              if (f.type === "joints_deg" && Array.isArray(val)) {
                // presets may be given in deg
                if (p.unit === "deg") {
                  try {
                    val = degToRad6(val);
                  } catch (err) {
                    toast(String(err.message || err), "err");
                    return;
                  }
                }
              }
              Recipes.setByPath(params, f.key, val);
              setStepParamObj(step.id, params);
              if (f.type === "tcp" || f.type === "g5_points") {
                rebuildForm();
                syncRawFromObj();
                toast((f.label || f.key) + " ← " + (p.label || "预设"), "ok");
                return;
              }
              if (f.type === "joints_deg") {
                input.value = JSON.stringify(radToDeg6(val));
              } else if (f.type === "json") {
                input.value = JSON.stringify(val, null, 2);
              } else if (f.type === "number") {
                input.value = val == null ? "" : String(val);
              } else if (f.type === "boolean") {
                input.checked = !!val;
              } else if (f.type === "multiselect") {
                const want = (function (v) {
                  if (v == null || v === "") return [];
                  if (Array.isArray(v)) return v.map(String);
                  return String(v)
                    .split(/[,;]/)
                    .map(function (s) {
                      return s.trim();
                    })
                    .filter(Boolean);
                })(val);
                Array.from(input.options).forEach(function (o) {
                  o.selected = want.indexOf(o.value) >= 0;
                });
              } else if (f.type === "select" || !f.type || f.type === "string") {
                input.value = val == null ? "" : String(val);
              }
              input.classList.remove("is-bad");
              syncRawFromObj();
              toast((f.label || f.key) + " ← " + (p.label || "预设"), "ok");
            });
            presetRow.appendChild(b);
          });
          lab.appendChild(presetRow);
        }
        const hintText = fieldHint(f);
        if (hintText) {
          const h = document.createElement("span");
          h.className = "muted recipe-field-hint";
          h.textContent = hintText;
          lab.appendChild(h);
        }
        formHost.appendChild(lab);
      });
      if (Array.isArray(step.paramActions) && step.paramActions.length) {
        const actRow = document.createElement("div");
        actRow.className = "recipe-field-presets recipe-step-actions";
        step.paramActions.forEach(function (act) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "btn ghost compact";
          b.textContent = act.label || act.id || "操作";
          b.addEventListener("click", function (ev) {
            ev.preventDefault();
            try {
              if (typeof act.apply === "function") act.apply(params, recipeCtx);
              if (step.id === "g5_prepare_ok" && params.mode) {
                recipeCtx.g5_mode = String(params.mode);
              }
              setStepParamObj(step.id, params);
              rebuildForm();
              syncRawFromObj();
              if (step.id === "g5_prepare_ok") patchRecipeStepStatus();
              toast(act.label || "已应用", "ok");
            } catch (err) {
              toast(String(err.message || err), "err");
            }
          });
          actRow.appendChild(b);
        });
        formHost.appendChild(actRow);
      }
    }

    wrap.querySelectorAll("[data-rpm]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = btn.getAttribute("data-rpm");
        if (m === "raw" && mode === "form") {
          // flush form→raw already synced; just show
        }
        if (m === "form" && (recipeParamMode[rid][step.id] || "form") === "raw") {
          applyRawToObj();
        }
        recipeParamMode[rid][step.id] = m;
        formHost.hidden = m !== "form";
        rawHost.hidden = m !== "raw";
        wrap.querySelectorAll("[data-rpm]").forEach((b) => {
          b.classList.toggle("active", b.getAttribute("data-rpm") === m);
        });
        if (m === "raw") syncRawFromObj();
        else rebuildForm();
      });
    });
    const resetBtn = wrap.querySelector("[data-rpm-reset]");
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        refreshStepParamsFromDefaults(step);
        params = getStepParamObj(step);
        rebuildForm();
        syncRawFromObj();
        toast(step.title + " 参数已恢复默认", "ok");
      });
    }
    const copyBtn = wrap.querySelector("[data-rpm-copy]");
    if (copyBtn) {
      copyBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        copyTextToClipboard(ta.value || "", "本步 Raw JSON 已复制");
      });
    }
    ta.addEventListener("change", applyRawToObj);
    ta.addEventListener("blur", applyRawToObj);
    rebuildForm();
    syncRawFromObj();
    // Initial paint of ② also pushes shared fields into ③/④ forms.
    if (step.id === "g4_bench") syncG4FollowersFromBench({ rerender: true });
  }

  function renderRecipePanel(opts) {
    opts = opts || {};
    const recipe = currentRecipe();
    const sum = $("recipeSummary");
    const host = $("recipeSteps");
    if (!recipe || !host) return;
    if (opts.soft && host.querySelector(".recipe-step[data-step-id]")) {
      patchRecipeStepStatus();
      return;
    }
    if (sum) sum.textContent = recipe.summary || "";
    if (recipe.profileHint && $("profileId") && $("profileId").value !== recipe.profileHint) {
      const opt = Array.from($("profileId").options || []).find(
        (o) => o.value === recipe.profileHint
      );
      if (opt) {
        $("profileId").value = recipe.profileHint;
        persistTargetPrefs();
        updateProfileAdapterHint();
      }
    }
    const rid = ensureRecipeParamBucket();
    const nextId = nextActionableStepId(recipe);
    const scrollTop = host.scrollTop;
    host.innerHTML = "";
    (recipe.steps || []).forEach((step) => {
      const st = recipeStepStatus[step.id] || { status: "idle" };
      const hasResult = !!recipeResults[step.id];
      const openPref = recipeParamOpen[rid][step.id];
      const shouldOpen =
        openPref === true ||
        (openPref == null && step.id === nextId && st.status !== "passed");
      const row = document.createElement("div");
      row.dataset.stepId = step.id;
      row.className =
        "recipe-step" +
        (st.status === "passed" ? " is-done" : "") +
        (st.status === "failed" ? " is-fail" : "") +
        (st.status === "running" ? " is-run" : "") +
        (st.status === "skipped" ? " is-skip" : "") +
        (selectedRecipeStep === step.id ? " is-selected" : "");
      const willSkip =
        st.status !== "passed" &&
        st.status !== "failed" &&
        st.status !== "running" &&
        st.status !== "skipped" &&
        recipeStepShouldSkip(step);
      const statusText =
        st.status === "passed"
          ? "通过"
          : st.status === "failed"
            ? "失败"
            : st.status === "running"
              ? "执行中…"
              : st.status === "skipped" || willSkip
                ? "将跳过"
                : "待执行";
      row.innerHTML = `
        <div class="recipe-step-head">
          <span class="recipe-step-title">${escapeHtml(step.title)}</span>
          <span class="recipe-step-status">${escapeHtml(statusText)}</span>
        </div>
        <div class="recipe-step-hint">${escapeHtml(step.hint || step.op || step.localPath || "")}${
          step.op ? ` · <code>${escapeHtml(step.op)}</code>` : ""
        }</div>
        <details class="recipe-param-details" ${shouldOpen ? "open" : ""}>
          <summary>参数设置（表单 / Raw JSON）</summary>
          <div class="recipe-param-host"></div>
        </details>
        <div class="row recipe-step-actions">
          <button type="button" class="btn compact" data-recipe-step="${escapeHtml(
            step.id
          )}">执行本步</button>
          <button type="button" class="btn ghost compact" data-recipe-view="${escapeHtml(
            step.id
          )}" ${hasResult ? "" : "disabled"}>查看结果</button>
        </div>`;
      host.appendChild(row);
      const details = row.querySelector(".recipe-param-details");
      if (details) {
        details.addEventListener("toggle", () => {
          recipeParamOpen[rid][step.id] = details.open;
        });
      }
      const paramHost = row.querySelector(".recipe-param-host");
      if (paramHost) renderStepParamEditor(step, paramHost);
      const btn = row.querySelector("[data-recipe-step]");
      if (btn) {
        btn.disabled = busy;
        btn.addEventListener("click", () => runRecipeStep(step.id, { fromAll: false }));
      }
      const viewBtn = row.querySelector("[data-recipe-view]");
      if (viewBtn) {
        viewBtn.addEventListener("click", () => selectRecipeStepResult(step.id));
      }
    });
    host.scrollTop = scrollTop;
    updateRecipeProgress();
  }

  function recipeStepPayload(step, data) {
    if (step.kind === "local") {
      return { payload: data, call: null, raw: data };
    }
    const body = (Recipes && Recipes.responseJson(data)) || data;
    const call = data && data.result && data.result.call;
    return { payload: body, call: call || null, raw: data };
  }

  function selectRecipeStepResult(stepId) {
    const entry = recipeResults[stepId];
    if (!entry) return;
    selectedRecipeStep = stepId;
    renderRecipePanel();
    showRecipePanel(entry.title, entry.payload, entry.ok, entry.call, {
      overview: Object.keys(recipeResults).length > 1,
    });
  }

  function buildRecipeOverviewHtml() {
    const recipe = currentRecipe();
    if (!recipe) return "";
    const pills = (recipe.steps || [])
      .filter((s) => recipeResults[s.id])
      .map((s) => {
        const r = recipeResults[s.id];
        const cls =
          "recipe-ov-pill" +
          (r.ok ? " ok" : " fail") +
          (selectedRecipeStep === s.id ? " active" : "");
        return `<button type="button" class="${cls}" data-ov-step="${escapeHtml(
          s.id
        )}">${escapeHtml(s.title)}</button>`;
      })
      .join("");
    if (!pills) return "";
    return `<div class="recipe-run-overview"><div class="subhead">功能组合各步（点选查看）</div><div class="recipe-ov-steps">${pills}</div></div>`;
  }

  function showRecipePanel(title, payload, ok, call, opts) {
    opts = opts || {};
    const entry =
      (selectedRecipeStep && recipeResults[selectedRecipeStep]) || null;
    $("docTitle").textContent = title;
    $("docBrief").textContent = ok
      ? isG2InjectPayload(payload)
        ? "G2 注入结果 · 执行侧按剧本失败（停因命中）才算通过；下方有字段解读"
        : isG5CalibPayload(payload)
          ? "G5 标定残差 · FK↔实测；下方字段卡解释各指标"
          : isG4BenchPayload(payload)
            ? "G4 Catalog 跑分 · 先看摘要与字段说明，再看试次表"
            : isG3GatePayload(payload)
              ? "G3 可执行性门禁 · PASS/REJECT 含义见字段解读"
              : isEc616PullPayload(payload)
                ? "R1 执行结果 · 指标卡 + 字段说明；三维区回放实测"
                : isPlanStepResult(selectedRecipeStep, payload)
                  ? "规划结果 · 字段说明 + 画布动画；原始 JSON 在右侧页签"
                  : "功能组合步骤结果 · 上方字段解读，可点胶囊切换步骤"
      : "功能组合步骤失败 · 请先读错误字段说明再查原始 JSON";
    $("docDetails").classList.add("hidden");
    $("reqBox").classList.add("hidden");
    let html = "";
    if (opts.overview) html += buildRecipeOverviewHtml();
    if (!ok) {
      html +=
        `<div class="rx-step-flag fail"><strong>本步失败</strong> · ${escapeHtml(
          title
        )} — 请结合「关键字段解读」与原始 JSON 排查</div>`;
    }
    html += visualizePayload(payload, call || null);
    if (ok && entry && entry.workspace) {
      const ws = entry.workspace;
      const nPath = (ws.path_frames || []).length;
      const nTraj = (ws.traj_frames || []).length;
      const isExc =
        selectedRecipeStep === "g11_excitation" || ws.source === "trajectory";
      const isDialect = ws.source === "dialect" || isDialectTranslateStep({
        id: selectedRecipeStep,
      });
      html =
        `<div class="r1-verdict ok"><div class="r1-verdict-title">${
          isDialect
            ? "方言轨迹已上画布"
            : isExc
              ? "激励轨迹已上画布"
              : "规划已上画布"
        }</div>` +
        `<div class="r1-verdict-sub">` +
        (isDialect
          ? `方言名义轨迹预览 ${nTraj || nPath} 采样 · 已暂停（不自动播放）`
          : isExc
            ? `时间轨迹 ${nTraj || nPath} 采样 · 动画播放中`
            : `路径 ${nPath} 路点` +
              (nTraj
                ? ` · 时间轨迹 ${nTraj} 采样 · 动画播放中`
                : " · 按路点动画播放中")) +
        `</div></div>` +
        html;
    }
    $("vizPane").innerHTML = html;
    $("vizPane").querySelectorAll("[data-ov-step]").forEach((btn) => {
      btn.addEventListener("click", () => selectRecipeStepResult(btn.dataset.ovStep));
    });
    $("rawPane").textContent = JSON.stringify(
      {
        step: selectedRecipeStep,
        ok,
        title,
        result: payload,
        workspace_summary: entry && entry.workspace
          ? {
              n_path: (entry.workspace.path_frames || []).length,
              n_traj: (entry.workspace.traj_frames || []).length,
              algorithm: entry.workspace.algorithm,
              job_id: entry.workspace.job_id,
            }
          : null,
        all_steps: Object.keys(recipeResults).map((id) => ({
          id,
          title: recipeResults[id].title,
          ok: recipeResults[id].ok,
        })),
      },
      null,
      2
    );
    setTab("viz");
    if (ok && isEc616PullPayload(payload) && payload.execution) {
      if (ArmViz && ArmViz.setPaused) ArmViz.setPaused(true);
      playMeasuredOnCanvas(payload.execution.measured || []);
    } else if (ok && entry && entry.workspace) {
      playPlanOnCanvas(entry.workspace);
    }
  }

  async function runRecipeOpenapiStep(step, stepOpts) {
    stepOpts = stepOpts || {};
    const body = effectiveStepBody(step);
    setStepParamObj(step.id, body);
    // G4: later steps inherit scene/repeats from the bench step.
    if (step.id === "g4_bench" && body && body.params) {
      recipeCtx.g4_scene_ids = body.params.scene_ids;
      recipeCtx.g4_n_repeats = body.params.n_repeats;
      recipeCtx.g4_timeout_s = body.params.timeout_s;
      recipeCtx.g4_check_executable = body.params.check_executable;
      recipeCtx.g4_profile_id = body.params.profile_id;
    }
    const path_params =
      step.pathParams && typeof step.pathParams === "object"
        ? step.pathParams
        : null;
    const payload = {
      ...target(),
      op: step.op,
      auto_prereq: false,
      allow_destructive: false,
      reset_context: false,
      body,
      body_provided: true,
      params: null,
      path_params,
      params_provided: false,
      history_kind: "recipe",
      history_run_id: recipeHistoryRunId,
      recipe_id: recipeId,
      history_finish: !!stepOpts.singleStep,
    };
    const r = await fetch("/api/cases/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await r.json();
    if (!r.ok) {
      throw new Error(
        typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)
      );
    }
    if (data.history_run_id) {
      recipeHistoryRunId = stepOpts.singleStep ? null : data.history_run_id;
    }
    if (stepOpts.singleStep) refreshHistoryList();
    if (data.result && step.op) {
      resultsByOp[step.op] = data.result;
      renderCases();
    }
    updateCtx(data.context);
    if (!data.ok) {
      const err =
        (data.result && data.result.check_error) ||
        data.error ||
        "步骤失败";
      throw new Error(err);
    }
    // Body-level ok (G+ / executability): HTTP may be 200 while payload.ok=false.
    const rj =
      (Recipes && Recipes.responseJson(data)) ||
      (data.result && data.result.call && data.result.call.response_json) ||
      null;
    if (rj && typeof rj === "object") {
      const bodyOk =
        rj.ok !== false &&
        rj.success !== false &&
        rj.trajectory_executable_ok !== false &&
        !(typeof rj.n_faults === "number" && rj.n_faults > 0);
      if (step.expectBodyOk === false) {
        // R3/G3/G4/G6: intentional reject — body must fail for the recipe step to pass.
        if (bodyOk) {
          const gate =
            rj.report && rj.report.gate != null ? String(rj.report.gate) : "";
          const want =
            rj.module_id === "G4" ||
            rj.module_id === "G5" ||
            (rj.report && (rj.report.trials || rj.report.points))
              ? "FAIL"
              : rj.success === false
                ? "规划失败"
                : "REJECT";
          throw new Error(
            gate
              ? "期望门槛/门禁 " + want + "，但返回 gate=" + gate
              : "期望本步失败（门禁/限幅/门槛/规划自检），但返回成功；请确认参数已收紧"
          );
        }
        // ok=false is success for this step — do not fall through to G+ error throw.
      } else if (step.expectBodyOk === true && !bodyOk) {
        const faults = Array.isArray(rj.faults) ? rj.faults.filter(Boolean) : [];
        const tax =
          rj.report && Array.isArray(rj.report.fault_codes)
            ? rj.report.fault_codes
            : [];
        const detailMsg = formatBodyFailDetail(rj, step);
        throw new Error(
          String(
            detailMsg ||
              rj.message ||
              (rj.report && rj.report.ui_blurb) ||
              rj.error ||
              (tax.length
                ? tax.slice(0, 4).join(" | ")
                : faults.length
                  ? faults.slice(0, 3).join(" | ")
                  : "可执行性/门禁未通过")
          )
        );
      } else if (rj.ok === false && (rj.error || rj.module_id)) {
        const tr = (rj.report && rj.report.tracking) || {};
        const bits = [
          String(rj.error || "接口业务未通过"),
          tr.peak_e_q_max_deg != null ? "peak_e=" + tr.peak_e_q_max_deg + "°" : null,
          tr.thresholds && tr.thresholds.e_max_deg != null
            ? "e_max=" + tr.thresholds.e_max_deg + "°"
            : null,
          tr.fault ? "fault=" + tr.fault : null,
          tr.stop_reason ? "stop=" + tr.stop_reason : null,
        ].filter(Boolean);
        const err = new Error(bits.join(" · "));
        err.gplusReport = rj;
        throw err;
      }
    }
    if (step.after) step.after(recipeCtx, data);
    applyG11ExcitationEcho(step);
    return data;
  }

  function applyG11ExcitationEcho(step) {
    if (!step || step.id !== "g11_excitation") return;
    const echo = recipeCtx && recipeCtx._g11_excitation_echo;
    if (!echo || typeof echo !== "object") return;
    const rid = ensureRecipeParamBucket();
    const cur =
      (recipeParamsStore[rid] && recipeParamsStore[rid][step.id]) || {};
    const next = Object.assign({}, cur);
    [
      "intensity",
      "center_q",
      "amplitude_rad",
      "omega_rad_s",
      "phase_rad",
      "duration_s",
      "v_max",
      "a_max",
      "dt",
    ].forEach(function (k) {
      if (echo[k] != null) next[k] = echo[k];
    });
    recipeParamsStore[rid][step.id] = next;
    delete recipeCtx._g11_excitation_echo;
    const host = document.querySelector(
      '.recipe-step[data-step-id="g11_excitation"] .recipe-param-host'
    );
    if (host && typeof renderStepParamEditor === "function") {
      try {
        renderStepParamEditor(step, host);
      } catch (_e) {
        /* ignore paint race */
      }
    }
    const sw = recipeCtx && recipeCtx._g11_excitation_safety;
    if (sw && sw.length && typeof setHealth === "function") {
      const nearLimit = sw.some(function (w) {
        return /中心|幅值|限位/.test(String(w));
      });
      setHealth(
        nearLimit ? "warn" : "ok",
        "② 激励已回写实际参数" +
          (nearLimit ? " · 近限位已挪中心/保幅值" : "") +
          " · " +
          sw.slice(0, 2).join("；")
      );
      delete recipeCtx._g11_excitation_safety;
    }
  }

  function robotIpValue() {
    const el = $("robotIp");
    return el ? el.value.trim() : "";
  }

  async function runRecipeLocalStep(step) {
    const opts = recipeOpts();
    const body = effectiveStepBody(step);
    if (opts.live) body.dry_run = false;
    setStepParamObj(step.id, body);
    if (body.dry_run === false) {
      const st = await refreshRobotStatus();
      if (st && st.connected) {
        if (!body.robot_ip) body.robot_ip = st.robot_ip || opts.robot_ip || null;
        if (!st.armed) {
          throw new Error(
            "真机执行前请先点侧栏「Arm」使能（已连接会话将被复用，勿二次占线）"
          );
        }
      } else if (!(body.robot_ip || opts.robot_ip)) {
        throw new Error("真机执行请先侧栏连接机械臂，或填写 robot_ip");
      } else if (!body.robot_ip && opts.robot_ip) {
        body.robot_ip = opts.robot_ip;
      }
    }
    if (!body.robot_ip && opts.robot_ip) body.robot_ip = opts.robot_ip;
    const method = step.localMethod || "POST";
    const url = step.localPath;
    const r = await fetch(url, {
      method: method,
      headers:
        method === "GET"
          ? { Accept: "application/json" }
          : { "Content-Type": "application/json", Accept: "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body),
    });
    const rawText = await r.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch (_) {
      throw new Error(
        r.ok
          ? "响应不是 JSON: " + String(rawText).slice(0, 180)
          : "HTTP " + r.status + ": " + String(rawText).slice(0, 180)
      );
    }
    if (!r.ok) {
      throw new Error(
        typeof data.detail === "string"
          ? data.detail
          : JSON.stringify(data.detail || data)
      );
    }
    if (body.dry_run === false) {
      refreshRobotStatus();
    }
    const expectStop = step.expectStop;
    if (expectStop) {
      const got =
        (data.execution && data.execution.stop_reason) ||
        data.stop_reason ||
        "";
      if (String(got) !== String(expectStop)) {
        throw new Error(
          "期望 stop_reason=" + expectStop + "，实际=" + (got || "(空)")
        );
      }
    } else if (data.ok === false) {
      const ex = data.execution || {};
      const faults = Array.isArray(ex.faults) ? ex.faults.filter(Boolean) : [];
      const stop = ex.stop_reason || data.error || "本机执行未通过";
      const detail =
        faults.length && String(faults[0]) !== String(stop)
          ? String(stop) + " · " + faults.slice(0, 3).join(" | ")
          : faults.length
            ? String(faults[0])
            : typeof data.report === "object" && data.report && data.report.detail
              ? data.report.detail
              : stop;
      throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    }
      if (step.after) step.after(recipeCtx, data);
    applyG11ExcitationEcho(step);
    return data;
  }

  /** Plan/export changed → drop stale pull command cache (even if pull already passed). */
  function invalidatePullCommandCache() {
    if (!recipeId || !recipeParamsStore[recipeId]) return;
    const store = recipeParamsStore[recipeId];
    Object.keys(store).forEach((sid) => {
      const body = store[sid];
      if (!body || typeof body !== "object") return;
      if (Object.prototype.hasOwnProperty.call(body, "commands")) {
        body.commands = null;
      }
    });
  }

  function recipeStepShouldSkip(step) {
    if (!step || typeof step.skipWhen !== "function") return false;
    try {
      return !!step.skipWhen(recipeCtx || {});
    } catch (e) {
      return false;
    }
  }

  async function runRecipeStep(stepId, opts) {
    opts = opts || {};
    if (busy && !opts.fromAll) return false;
    const recipe = currentRecipe();
    if (!recipe) return false;
    const step = (recipe.steps || []).find((s) => s.id === stepId);
    if (!step) return false;

    if (recipeStepShouldSkip(step)) {
      const reason =
        "已选真机 manual 路径，跳过链路超差演示（④⑤）";
      recipeStepStatus[step.id] = { status: "skipped", detail: reason };
      recipeResults[step.id] = {
        title: step.title,
        ok: true,
        payload: {
          ok: true,
          skipped: true,
          reason: reason,
          ui_blurb: reason,
        },
        call: null,
      };
      selectedRecipeStep = step.id;
      renderRecipePanel(opts.fromAll ? { soft: true } : undefined);
      if (!opts.fromAll) {
        showRecipePanel(step.title, recipeResults[step.id].payload, true, null, {
          overview: Object.keys(recipeResults).length > 1,
        });
        toast(step.title + " · 已跳过", "ok");
      }
      return true;
    }

    if (!flushRecipeRawEditor(step.id)) {
      return false;
    }
    if (!opts.fromAll) setBusy(true);
    recipeStepStatus[step.id] = { status: "running" };
    renderRecipePanel({ soft: true });
    setHealth("warn", step.title + "…");
    if (Ux && Ux.setTaskProgress)
      Ux.setTaskProgress(true, "功能组合 · " + step.title, opts.progress || 0.1);

    try {
      let data;
      if (step.kind === "local") data = await runRecipeLocalStep(step);
      else
        data = await runRecipeOpenapiStep(step, {
          singleStep: !opts.fromAll,
        });
      // Re-plan/export must not leave ④ pull stuck on the first export stream.
      if (step.id === "plan" || step.op === "POST /api/plan/run") {
        recipeCtx.commands = null;
        recipeCtx.nominal = null;
        invalidatePullCommandCache();
      }
      if (isDialectTranslateStep(step)) {
        invalidatePullCommandCache();
      }
      refreshPendingStepParams();
      if (
        isDialectTranslateStep(step) &&
        Array.isArray(recipeCtx.commands) &&
        recipeCtx.commands.length
      ) {
        const pull = (recipe.steps || []).find(
          (s) =>
            s.id === "pull" ||
            String(s.localPath || "").indexOf("pull-run") >= 0
        );
        if (pull) refreshStepParamsFromDefaults(pull);
        const g2inj = (recipe.steps || []).find(
          (s) =>
            s.id === "g2_inject" ||
            String(s.localPath || "").indexOf("/api/ec616/g2/run-scenario") >= 0
        );
        if (g2inj) refreshStepParamsFromDefaults(g2inj);
      }
      // After pull, force G1 materials from ctx (drop sticky empty measured).
      if (
        step.id === "pull" ||
        String(step.localPath || "").indexOf("pull-run") >= 0
      ) {
        const g1 = (recipe.steps || []).find((s) => s.id === "g1_analyze");
        if (g1) refreshStepParamsFromDefaults(g1);
      }
      // After G2 inject, refresh analyze materials from ctx.g2_materials.
      if (
        step.id === "g2_inject" ||
        String(step.localPath || "").indexOf("/api/ec616/g2/run-scenario") >= 0
      ) {
        const g2 = (recipe.steps || []).find((s) => s.id === "g2_analyze");
        if (g2) refreshStepParamsFromDefaults(g2);
      }
      // After G4 bench, push scene_ids / n_repeats into reject + restore steps.
      if (step.id === "g4_bench") {
        (recipe.steps || []).forEach(function (s) {
          if (s.id === "g4_reject" || s.id === "g4_pass_again")
            refreshStepParamsFromDefaults(s);
        });
      }
      // After G5 prepare, refresh analyze materials from ctx.
      if (step.id === "g5_prepare_ok") {
        const a = (recipe.steps || []).find(function (s) {
          return s.id === "g5_analyze_pass";
        });
        if (a) refreshStepParamsFromDefaults(a);
      }
      if (step.id === "g5_prepare_fail") {
        const a = (recipe.steps || []).find(function (s) {
          return s.id === "g5_analyze_fail";
        });
        if (a) refreshStepParamsFromDefaults(a);
      }
      const packed = recipeStepPayload(step, data);
      const viz = packed.payload != null ? packed.payload : packed;
      const call = packed.call || null;
      recipeResults[step.id] = {
        title: step.title,
        ok: true,
        payload: viz,
        call,
        raw: packed.raw || data,
      };
      if (
        step.id === "plan" ||
        step.op === "POST /api/plan/run" ||
        isExcitationStep(step) ||
        isDialectTranslateStep(step)
      ) {
        try {
          const ws = await attachWorkspaceForStep(step, viz);
          if (ws) {
            recipeResults[step.id].workspace = ws;
            recipeCtx.workspace = ws;
          } else if (isDialectTranslateStep(step)) {
            toast(step.title + " 通过，但无可播放轨迹帧", "warn");
          }
        } catch (vizErr) {
          toast(
            (isDialectTranslateStep(step)
              ? "方言导出成功"
              : isExcitationStep(step)
                ? "激励成功"
                : "规划成功") +
              "，但画布加载失败: " +
              String(vizErr.message || vizErr),
            "warn"
          );
        }
      }
      recipeStepStatus[step.id] = { status: "passed" };
      selectedRecipeStep = step.id;
      renderRecipePanel();
      showRecipePanel(step.title, viz, true, call, {
        overview: opts.fromAll || Object.keys(recipeResults).length > 1,
      });
      setHealth("ok", step.title + " 通过");
      if (!opts.fromAll) toast(step.title + " 通过", "ok");
      wf({ test: true, report: true }, "④ 步骤完成 · 点「查看结果」可回看任一步");
      if (Ux && Ux.markAccept) {
        Ux.markAccept("test", true);
        Ux.markAccept("report", true);
      }
      return true;
    } catch (err) {
      const failPayload =
        err && err.gplusReport
          ? Object.assign({ ok: false, error: String(err.message || err) }, err.gplusReport)
          : { ok: false, error: String(err.message || err) };
      recipeResults[step.id] = {
        title: step.title,
        ok: false,
        payload: failPayload,
        call: null,
      };
      recipeStepStatus[step.id] = {
        status: "failed",
        detail: String(err.message || err),
      };
      selectedRecipeStep = step.id;
      renderRecipePanel();
      showRecipePanel(step.title, failPayload, false, null, {
        overview: opts.fromAll || Object.keys(recipeResults).length > 1,
      });
      setHealth("fail", step.title + " 失败");
      toast(String(err.message || err), "err");
      return false;
    } finally {
      if (!opts.fromAll) {
        if (Ux && Ux.setTaskProgress) Ux.setTaskProgress(false);
        setBusy(false);
      }
    }
  }

  let selectedHistoryRunId = null;

  function historyKindLabel(kind) {
    if (kind === "recipe") return "组合";
    if (kind === "unit") return "单测";
    if (kind === "replay") return "重现";
    return kind || "?";
  }

  function formatHistoryTime(iso) {
    if (!iso) return "—";
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso.slice(0, 19);
      return d.toLocaleString();
    } catch (_) {
      return String(iso).slice(0, 19);
    }
  }

  function setHistoryStatus(text) {
    const el = $("historyStatus");
    if (el) el.textContent = text || "";
  }

  function clearHistoryDetail(msg) {
    const pane = $("historyDetail");
    if (!pane) return;
    pane.innerHTML =
      '<p class="hint">' +
      escapeHtml(msg || "选择一条 run 查看 steps。") +
      "</p>";
  }

  function renderHistoryDetail(run) {
    const pane = $("historyDetail");
    if (!pane || !run) return;
    const okPill =
      run.ok === true
        ? '<span class="pill ok">通过</span>'
        : run.ok === false
          ? '<span class="pill fail">失败</span>'
          : '<span class="pill warn">进行中</span>';
    const steps = run.steps || [];
    const stepHtml = steps.length
      ? `<ul class="history-steps">${steps
          .map((s) => {
            const ok =
              s.response_ok === true
                ? "ok"
                : s.response_ok === false
                  ? "fail"
                  : "warn";
            const status =
              s.response_status != null ? "HTTP " + s.response_status : "—";
            const ms =
              s.elapsed_ms != null ? Math.round(s.elapsed_ms) + " ms" : "—";
            const err = s.error
              ? `<div class="hs-meta">错误：${escapeHtml(String(s.error))}</div>`
              : "";
            const trunc = s.truncated
              ? '<div class="hs-meta">请求体已截断，重现可能跳过</div>'
              : "";
            return `<li class="history-step">
              <div class="hs-op">${escapeHtml(String(s.seq ?? ""))}. ${escapeHtml(
                s.op || s.method + " " + (s.path || "")
              )}</div>
              <div class="hs-meta"><span class="pill ${ok}">${ok === "ok" ? "成功" : ok === "fail" ? "失败" : "—"}</span>
                · ${escapeHtml(status)} · ${escapeHtml(ms)}
                ${s.method ? " · " + escapeHtml(s.method) : ""}
                ${s.path ? " · " + escapeHtml(s.path) : ""}</div>
              ${err}${trunc}
            </li>`;
          })
          .join("")}</ul>`
      : '<p class="muted">该 run 无 steps。</p>';
    pane.innerHTML = `
      <div class="history-detail-head">
        ${okPill}
        <strong>${escapeHtml(historyKindLabel(run.kind))}</strong>
        ${run.recipe_id ? "<span>" + escapeHtml(run.recipe_id) + "</span>" : ""}
        <span class="history-detail-id">${escapeHtml(run.run_id)}</span>
      </div>
      <div class="hs-meta muted" style="margin-bottom:8px">
        开始 ${escapeHtml(formatHistoryTime(run.started_at))}
        · 结束 ${escapeHtml(formatHistoryTime(run.finished_at))}
        · ${steps.length} 步
      </div>
      <div class="row" style="gap:8px;margin-bottom:10px">
        <button type="button" class="btn compact primary" id="btnHistoryReplaySel">重现</button>
        <button type="button" class="btn ghost compact" id="btnHistoryDeleteSel">删除</button>
      </div>
      ${stepHtml}`;
    const replayBtn = $("btnHistoryReplaySel");
    if (replayBtn)
      replayBtn.addEventListener("click", () => replayHistoryRun(run.run_id));
    const delBtn = $("btnHistoryDeleteSel");
    if (delBtn)
      delBtn.addEventListener("click", () => deleteHistoryRun(run.run_id));
  }

  async function selectHistoryRun(runId) {
    if (!runId) return;
    selectedHistoryRunId = runId;
    const list = $("historyList");
    if (list) {
      list.querySelectorAll(".history-item").forEach((li) => {
        li.classList.toggle("is-selected", li.dataset.runId === runId);
      });
    }
    const pane = $("historyDetail");
    if (pane) pane.innerHTML = '<p class="muted">加载中…</p>';
    try {
      const r = await fetch(
        "/api/history/runs/" + encodeURIComponent(runId)
      );
      const data = await r.json();
      if (!r.ok) {
        throw new Error(
          typeof data.detail === "string" ? data.detail : r.statusText
        );
      }
      renderHistoryDetail(data.run);
    } catch (err) {
      clearHistoryDetail("加载失败：" + String(err.message || err));
    }
  }

  function renderHistoryList(runs) {
    const el = $("historyList");
    if (!el) return;
    if (!runs || !runs.length) {
      el.innerHTML = '<li class="muted">尚无记录</li>';
      selectedHistoryRunId = null;
      clearHistoryDetail("尚无记录。跑组合或单测后会出现在这里。");
      setHistoryStatus("0 条");
      return;
    }
    setHistoryStatus(runs.length + " 条");
    el.innerHTML = runs
      .map((run) => {
        const okPill =
          run.ok === true
            ? '<span class="pill ok">通过</span>'
            : run.ok === false
              ? '<span class="pill fail">失败</span>'
              : '<span class="pill warn">进行中</span>';
        const rid = escapeHtml(run.recipe_id || "");
        const steps = `${run.steps_ok ?? 0}/${run.step_count ?? 0}`;
        const selected =
          run.run_id === selectedHistoryRunId ? " is-selected" : "";
        return `<li class="history-item${selected}" data-run-id="${escapeHtml(
          run.run_id
        )}" tabindex="0">
          <span class="history-meta">${escapeHtml(formatHistoryTime(run.started_at))}
            · <strong>${escapeHtml(historyKindLabel(run.kind))}</strong>
            ${rid ? " · " + rid : ""}
            · 步 ${escapeHtml(steps)}</span>
          ${okPill}
        </li>`;
      })
      .join("");
    el.querySelectorAll(".history-item").forEach((li) => {
      li.addEventListener("click", () => selectHistoryRun(li.dataset.runId));
      li.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          selectHistoryRun(li.dataset.runId);
        }
      });
    });
    if (
      selectedHistoryRunId &&
      runs.some((r) => r.run_id === selectedHistoryRunId)
    ) {
      selectHistoryRun(selectedHistoryRunId);
    } else if (runs[0]) {
      selectHistoryRun(runs[0].run_id);
    }
  }

  async function refreshHistoryList() {
    const el = $("historyList");
    if (!el) return;
    try {
      const r = await fetch("/api/history/runs?limit=50");
      const data = await r.json();
      if (!r.ok) throw new Error(data.detail || r.statusText);
      renderHistoryList(data.runs || []);
    } catch (err) {
      el.innerHTML = `<li class="muted">加载失败：${escapeHtml(
        String(err.message || err)
      )}</li>`;
      setHistoryStatus("加载失败");
      clearHistoryDetail("列表加载失败。");
    }
  }

  function openHistoryModal() {
    const m = $("historyModal");
    if (!m) return;
    m.hidden = false;
    refreshHistoryList();
  }

  function closeHistoryModal() {
    const m = $("historyModal");
    if (m) m.hidden = true;
  }

  function onHistoryModalClick(ev) {
    const t = ev.target;
    if (!t) return;
    if (t.getAttribute && t.getAttribute("data-history-close") != null) {
      closeHistoryModal();
      return;
    }
    if (t.classList && t.classList.contains("modal-backdrop")) {
      closeHistoryModal();
    }
  }

  function onHistoryModalKeydown(ev) {
    if (ev.key !== "Escape") return;
    const m = $("historyModal");
    if (!m || m.hidden) return;
    ev.preventDefault();
    ev.stopPropagation();
    closeHistoryModal();
  }

  async function deleteHistoryRun(runId) {
    if (!runId) return;
    if (!window.confirm("删除该历史 run 及其 steps？不可恢复。")) return;
    try {
      const r = await fetch(
        "/api/history/runs/" + encodeURIComponent(runId),
        { method: "DELETE" }
      );
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        throw new Error(
          typeof data.detail === "string" ? data.detail : r.statusText
        );
      }
      if (selectedHistoryRunId === runId) selectedHistoryRunId = null;
      toast("已删除历史记录", "ok");
      await refreshHistoryList();
    } catch (err) {
      toast(String(err.message || err), "err");
    }
  }

  async function replayHistoryRun(runId) {
    if (!runId || busy) return;
    setBusy(true);
    setHealth("warn", "重现历史…");
    try {
      const r = await fetch(
        "/api/history/runs/" + encodeURIComponent(runId) + "/replay",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(target()),
        }
      );
      const data = await r.json();
      if (!r.ok) {
        throw new Error(
          typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)
        );
      }
      toast(
        data.ok
          ? "重现完成 · 新 run " + String(data.run_id || "").slice(0, 8)
          : "重现结束（部分失败）",
        data.ok ? "ok" : "warn"
      );
      if ($("rawPane")) {
        $("rawPane").textContent = JSON.stringify(data, null, 2);
        setTab("raw");
      }
      if (data.run_id) selectedHistoryRunId = data.run_id;
      await refreshHistoryList();
    } catch (err) {
      toast(String(err.message || err), "err");
    } finally {
      setBusy(false);
    }
  }

  async function finishRecipeHistoryRun(ok) {
    if (!recipeHistoryRunId) return;
    const runId = recipeHistoryRunId;
    recipeHistoryRunId = null;
    try {
      await fetch(
        "/api/history/runs/" + encodeURIComponent(runId) + "/finish",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ok: !!ok }),
        }
      );
    } catch (_) {
      /* best-effort */
    }
    refreshHistoryList();
  }

  async function runRecipeAll() {
    if (busy || recipeRunning) return;
    const recipe = currentRecipe();
    if (!recipe) return;
    if (!(await preflightRecipeRun(recipe))) return;
    recipeRunning = true;
    setBusy(true);
    recipeHistoryRunId = null;
    recipeCtx = {};
    recipeStepStatus = {};
    recipeResults = {};
    selectedRecipeStep = null;
    if (recipeId) recipeParamOpen[recipeId] = {};
    renderRecipePanel();
    setHealth("warn", "功能组合一键执行…");
    if (Ux && Ux.setTaskProgress)
      Ux.setTaskProgress(true, "功能组合一键执行…", 0.02);
    let ok = true;
    try {
      const steps = recipe.steps || [];
      for (let i = 0; i < steps.length; i++) {
        const frac = (i + 0.5) / Math.max(1, steps.length);
        if (Ux && Ux.setTaskProgress)
          Ux.setTaskProgress(true, "功能组合 · " + steps[i].title, frac);
        const passed = await runRecipeStep(steps[i].id, {
          fromAll: true,
          progress: frac,
        });
        if (!passed) {
          ok = false;
          break;
        }
      }
      if (Object.keys(recipeResults).length) {
        const lastId =
          selectedRecipeStep ||
          (recipe.steps || []).map((s) => s.id).filter((id) => recipeResults[id]).pop();
        if (lastId) selectRecipeStepResult(lastId);
      }
      if (ok) {
        setHealth("ok", "功能组合完成");
        toast((recipe.title || "功能组合") + " 完成 · 可点各步查看结果", "ok");
        wf(
          { test: true, report: true },
          "⑤ 功能组合完成 · 点步骤/胶囊查看各 API 可视化"
        );
        if (Ux && Ux.markAccept) {
          Ux.markAccept("test", true);
          Ux.markAccept("report", true);
          if (recipe.id === "ec616_r8_api") Ux.markAccept("r8", true);
        }
      }
      await finishRecipeHistoryRun(ok);
    } finally {
      recipeRunning = false;
      if (Ux && Ux.setTaskProgress) Ux.setTaskProgress(false);
      setBusy(false);
      if (recipeHistoryRunId) {
        finishRecipeHistoryRun(false);
      }
    }
  }

  function setRobotLinkPill(kind, text) {
    const el = $("robotLinkPill");
    if (!el) return;
    el.className = "pill " + (kind || "warn");
    el.textContent = text;
  }

  function setRobotPhasePill(phase, fault) {
    const el = $("robotPhasePill");
    if (!el) return;
    const p = phase || "IDLE";
    const bad = p === "FAULT" || !!fault;
    el.className = "pill " + (bad ? "fail" : p === "STREAMING" || p === "ARMED" ? "ok" : "");
    el.textContent = fault ? "phase " + p + " · " + fault : "phase " + p;
  }

  function setRobotGateButtons(st) {
    const connected = !!(st && st.connected);
    const armed = !!(st && st.armed);
    if ($("btnRobotDisconnect")) $("btnRobotDisconnect").hidden = !connected;
    if ($("btnRobotArm")) $("btnRobotArm").hidden = !connected;
    if ($("btnRobotDisarm")) $("btnRobotDisarm").hidden = !connected;
    if ($("btnCopyJoints")) $("btnCopyJoints").hidden = !connected;
    if ($("btnRobotTorqueProbe")) $("btnRobotTorqueProbe").hidden = !connected;
    if (!connected && $("robotTorquePill")) $("robotTorquePill").hidden = true;
    if ($("btnRobotArm")) $("btnRobotArm").disabled = !connected || armed || !!(st && st.soft_estop);
    if ($("btnRobotDisarm")) $("btnRobotDisarm").disabled = !connected || !armed;
    if ($("btnRobotConnect"))
      $("btnRobotConnect").textContent = connected ? "已连接" : "连接";
    if ($("reconnectMax") && st && st.reconnect_max != null)
      $("reconnectMax").value = String(st.reconnect_max);
    if (
      $("monitorStaleS") &&
      st &&
      st.safety &&
      st.safety.config &&
      st.safety.config.monitor_stale_s != null
    ) {
      $("monitorStaleS").value = String(st.safety.config.monitor_stale_s);
    }
  }

  async function refreshRobotStatus() {
    try {
      const st = await (await fetch("/api/robot/status")).json();
      setRobotPhasePill(
        st.phase || (st.safety && st.safety.phase),
        st.safety && st.safety.last_fault
      );
      setRobotGateButtons(st);
      if (st.soft_estop) {
        setRobotLinkPill("fail", "急停锁存");
        if ($("btnRobotEstopClear")) $("btnRobotEstopClear").hidden = false;
      } else if ($("btnRobotEstopClear")) {
        $("btnRobotEstopClear").hidden = true;
      }
      if (st.connected) {
        setRobotLinkPill(st.armed ? "ok" : "warn", st.armed ? "已使能" : "已连接·未使能");
        robotConnected = true;
        if (!liveSyncBooted) {
          liveSyncBooted = true;
          resumeLiveJointSync(st.q_rad || null, { fitCamera: true });
        }
      } else if (!st.soft_estop) {
        setRobotLinkPill("warn", "未连接");
        robotConnected = false;
        liveSyncBooted = false;
        lastLiveQ = null;
        if (ArmViz && ArmViz.clearLiveJoints) ArmViz.clearLiveJoints();
        stopJointPoll();
      }
      return st;
    } catch (_) {
      return null;
    }
  }

  function formatJoints(q) {
    if (!Array.isArray(q) || !q.length) return "—";
    return q
      .slice(0, 6)
      .map(function (v) {
        return Number(v).toFixed(3);
      })
      .join("  ");
  }

  function isVizCollapsed() {
    const stage = $("vizStage");
    return !!(stage && stage.classList.contains("is-collapsed"));
  }

  function setVizCollapsed(collapsed) {
    const stage = $("vizStage");
    const btn = $("btnVizFold");
    if (!stage) return;
    stage.classList.toggle("is-collapsed", !!collapsed);
    try {
      localStorage.setItem("armClient.vizCollapsed", collapsed ? "1" : "0");
    } catch (_) {}
    if (btn) {
      btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
      btn.textContent = collapsed ? "展开画布" : "折叠画布";
      btn.title = collapsed
        ? "展开三维画布"
        : "折叠三维画布，把空间留给下方结果";
    }
    if (!collapsed && ArmViz && ArmViz.resize) {
      requestAnimationFrame(function () {
        ArmViz.resize();
      });
    }
  }

  function initVizFold() {
    const btn = $("btnVizFold");
    if (!btn) return;
    let collapsed = false;
    try {
      collapsed = localStorage.getItem("armClient.vizCollapsed") === "1";
    } catch (_) {}
    setVizCollapsed(collapsed);
    btn.addEventListener("click", function () {
      setVizCollapsed(!isVizCollapsed());
    });
  }

  function initCanvas() {
    if (!ArmViz || !$("vizHost")) return;
    try {
      ArmViz.init($("vizHost"), $("vizHint"));
      vizReady = true;
      if (ArmViz.setPaused) ArmViz.setPaused(true);
      if (ArmViz.setVizEmpty) ArmViz.setVizEmpty(true);
      window.addEventListener("resize", function () {
        if (isVizCollapsed()) return;
        if (ArmViz.resize) ArmViz.resize();
      });
    } catch (err) {
      console.warn("ArmViz init failed", err);
      vizReady = false;
    }
  }

  async function refreshCanvas(opts) {
    opts = opts || {};
    if (!vizReady || !ArmViz) return;
    try {
      await fetch("/api/proxy-target", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target()),
      });
      const qForPreview =
        opts.q ||
        (robotConnected && Array.isArray(lastLiveQ) ? lastLiveQ : null);
      const r = await fetch("/api/viz/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...target(),
          q: qForPreview,
          load_profile: opts.load_profile !== false,
        }),
      });
      const data = await r.json();
      if (!r.ok) {
        throw new Error(
          typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)
        );
      }
      data.path_frames = data.frames || data.path_frames || [];
      data.traj_frames = data.traj_frames || [];
      if (ArmViz.showWorkspace) {
        ArmViz.showWorkspace(data, {
          keepCamera: opts.keepCamera !== false,
          fitCamera: !!opts.fitCamera,
        });
      } else if (ArmViz.showTrajectory) {
        ArmViz.showTrajectory(data, {
          keepCamera: opts.keepCamera !== false,
          fitCamera: !!opts.fitCamera,
        });
      }
      if (ArmViz.setPaused) ArmViz.setPaused(true);
      if (ArmViz.setVizEmpty) ArmViz.setVizEmpty(false);
      if (robotConnected && Array.isArray(lastLiveQ) && lastLiveQ.length) {
        applyLiveJoints(lastLiveQ);
        if (ArmViz.whenUrdfReady) {
          ArmViz.whenUrdfReady().then(function () {
            if (robotConnected && lastLiveQ) applyLiveJoints(lastLiveQ);
          });
        }
      } else if ($("liveJointReadout") && !robotConnected) {
        $("liveJointReadout").textContent =
          "名义 q(rad) " + formatJoints(data.q || (data.frames && data.frames[0] && data.frames[0].q));
      }
    } catch (err) {
      if ($("vizHint"))
        $("vizHint").textContent = "画布加载失败: " + String(err.message || err);
    }
  }

  function applyLiveJoints(q) {
    if (!Array.isArray(q) || !q.length) return;
    lastLiveQ = q.map(Number);
    if (!vizReady || !ArmViz) return;
    stopR1Playback();
    if (ArmViz.setLiveJoints) ArmViz.setLiveJoints(lastLiveQ);
    else if (ArmViz.applyFrame) ArmViz.applyFrame({ q: lastLiveQ, live: true });
    if (ArmViz.setPaused) ArmViz.setPaused(true);
    if ($("liveJointReadout")) {
      $("liveJointReadout").textContent =
        "实测 q(rad) " + formatJoints(lastLiveQ) + (robotConnected ? " · 已连接" : "");
    }
  }

  function stopJointPoll() {
    if (jointPollTimer) {
      clearInterval(jointPollTimer);
      jointPollTimer = null;
    }
  }

  function startJointPoll() {
    stopJointPoll();
    let jointFailStreak = 0;
    jointPollTimer = setInterval(async function () {
      if (!robotConnected) return;
      try {
        const r = await fetch("/api/robot/joints");
        const raw = await r.text();
        let data = null;
        try {
          data = raw ? JSON.parse(raw) : {};
        } catch (_) {
          setRobotLinkPill("fail", "读角异常");
          return;
        }
        if (!r.ok) {
          jointFailStreak += 1;
          const msg =
            (data.detail && data.detail.message) ||
            (typeof data.detail === "string" ? data.detail : "读角失败");
          const short =
            String(msg).length > 18 ? String(msg).slice(0, 18) + "…" : String(msg);
          setRobotLinkPill("fail", short || "读角失败");
          if ($("vizHint")) $("vizHint").textContent = String(msg);
          // Sync estop / disconnect so pills match server (avoid sticky 已连接+读角失败).
          if (jointFailStreak === 1 || jointFailStreak % 8 === 0) {
            refreshRobotStatus();
          }
          return;
        }
        if (jointFailStreak > 0) {
          jointFailStreak = 0;
          refreshRobotStatus();
        }
        if (data.phase) setRobotPhasePill(data.phase, null);
        applyLiveJoints(data.q_rad);
      } catch (err) {
        setRobotLinkPill("fail", "读角异常");
      }
    }, 120);
  }

  async function resumeLiveJointSync(seedQ, opts) {
    opts = opts || {};
    if (!robotConnected) return;
    const fit = opts.fitCamera !== false;
    stopR1Playback();
    if (Array.isArray(seedQ) && seedQ.length) applyLiveJoints(seedQ);
    await refreshCanvas({
      q: Array.isArray(seedQ) && seedQ.length ? seedQ : lastLiveQ,
      fitCamera: fit,
      keepCamera: !fit,
    });
    if (ArmViz && ArmViz.setPaused) ArmViz.setPaused(true);
    startJointPoll();
    try {
      const r = await fetch("/api/robot/joints");
      const data = await r.json();
      if (r.ok && data.q_rad) applyLiveJoints(data.q_rad);
    } catch (_) {}
  }

  async function fetchCurrentJointsRad() {
    if (robotConnected) {
      const r = await fetch("/api/robot/joints");
      const data = await r.json();
      if (!r.ok) {
        throw new Error(
          (data.detail && data.detail.message) ||
            (typeof data.detail === "string" ? data.detail : "读角失败")
        );
      }
      if (!Array.isArray(data.q_rad) || !data.q_rad.length) {
        throw new Error("读角结果为空");
      }
      applyLiveJoints(data.q_rad);
      return { q: data.q_rad.map(Number), payload: data };
    }
    if (Array.isArray(lastLiveQ) && lastLiveQ.length) {
      return { q: lastLiveQ.map(Number), payload: null };
    }
    throw new Error("请先连接机械臂后再同步关节角");
  }

  function setRobotTorquePill(kind, text) {
    const el = $("robotTorquePill");
    if (!el) return;
    el.hidden = false;
    el.className = "pill " + (kind || "");
    el.textContent = text || "τ —";
  }

  async function probeRobotTorque() {
    if (!robotConnected) {
      toast("请先连接机械臂", "warn");
      return;
    }
    setBusy(true);
    setHealth("warn", "探测力矩…");
    try {
      const r = await fetch("/api/robot/torque-probe");
      const data = await r.json();
      if (!r.ok) {
        const msg =
          (data.detail && data.detail.message) ||
          (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail || data));
        throw new Error(msg);
      }
      const tau = Array.isArray(data.tau) ? data.tau : [];
      const preview = tau
        .slice(0, 6)
        .map((x) => (x == null || Number.isNaN(Number(x)) ? "—" : Number(x).toFixed(3)))
        .join(", ");
      const fields = (data.present_fields || []).join(", ") || "无";
      if (data.usable) {
        setRobotTorquePill("ok", "τ 可用");
        toast(data.message || "力矩可用", "ok");
        setHealth("ok", "力矩可用 · " + (data.tau_unit || "nm"));
      } else if (data.present_fields && data.present_fields.length) {
        setRobotTorquePill("warn", data.all_zero ? "τ 全 0" : "τ 弱");
        toast(data.message || "有字段但当前不可用", "warn");
        setHealth("warn", "力矩探测：字段有、数值弱");
      } else {
        setRobotTorquePill("fail", "τ 无");
        toast(data.message || "无力矩字段", "err");
        setHealth("fail", "monitor 无力矩");
      }
      if ($("rawPane")) {
        $("rawPane").textContent = JSON.stringify(data, null, 2);
      }
      if ($("vizPane")) {
        $("vizPane").innerHTML =
          `<div class="r1-verdict ${
            data.usable ? "ok" : data.present_fields && data.present_fields.length ? "" : "fail"
          }">` +
          `<div class="r1-verdict-title">力矩探测</div>` +
          `<div class="r1-verdict-sub">${escapeHtml(data.message || "")}</div></div>` +
          `<div class="viz-chips">` +
          chip(`unit=${data.tau_unit || "—"}`, data.usable ? "ok" : "") +
          chip(`fields=${fields}`) +
          chip(`usable=${!!data.usable}`, data.usable ? "ok" : "fail") +
          `</div>` +
          `<div class="subhead">当前 τ</div>` +
          `<pre class="detail" style="margin:0;white-space:pre-wrap">[${escapeHtml(
            preview
          )}]</pre>` +
          `<p class="muted" style="margin-top:8px;font-size:12px">完整结果已写入「原始 JSON」。静止时全 0 可轻动关节后再点一次。</p>`;
        setTab("viz");
      }
    } catch (err) {
      setRobotTorquePill("fail", "τ 失败");
      toast(String(err.message || err), "err");
      setHealth("fail", "力矩探测失败");
    } finally {
      setBusy(false);
    }
  }

  async function copyTextToClipboard(text, okMsg) {
    const t = text == null ? "" : String(text);
    if (!t.trim() || t === "尚无结果。") {
      toast("没有可复制的 JSON", "warn");
      return false;
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(t);
      } else {
        const ta = document.createElement("textarea");
        ta.value = t;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      toast(okMsg || "已复制 JSON", "ok");
      return true;
    } catch (err) {
      toast("复制失败: " + String(err.message || err), "err");
      return false;
    }
  }

  async function copyCurrentJoints() {
    try {
      const got = await fetchCurrentJointsRad();
      const q = got.q;
      const payload = got.payload;
      const text = JSON.stringify(q);
      await copyTextToClipboard(text, "已复制 q_rad: " + formatJoints(q));
      if ($("liveJointReadout")) {
        $("liveJointReadout").textContent =
          "已复制 q(rad) " +
          formatJoints(q) +
          (payload && payload.q_deg
            ? " · deg " + formatJoints(payload.q_deg)
            : "");
      }
    } catch (err) {
      toast(String(err.message || err), "err");
    }
  }

  function isJointSyncField(f) {
    if (!f) return false;
    if (f.syncJoints === false) return false;
    if (f.type !== "json" && f.type !== "joints_deg") return false;
    if (f.syncJoints || f.type === "joints_deg") return true;
    const key = String(f.key || "").toLowerCase();
    if (
      key === "start" ||
      key === "goal" ||
      key === "start_q" ||
      key === "goal_q" ||
      key === "q_start" ||
      key === "q_goal" ||
      /(^|\.)(start|goal)_?q?$/.test(key) ||
      /(^|\.)q_(start|goal)$/.test(key)
    ) {
      return true;
    }
    const label = String(f.label || "");
    return /起点|终点|\bstart\b|\bgoal\b/i.test(label);
  }

  async function connectRobot() {
    const ip = robotIpValue();
    if (!ip) {
      toast("请先填写机械臂 IP", "warn");
      setRobotLinkPill("warn", "未填 IP");
      return;
    }
    setBusy(true);
    setRobotLinkPill("warn", "连接中…");
    try {
      const tcpPort = parseInt(($("robotTcpPort") && $("robotTcpPort").value) || "8055", 10);
      const monPort = parseInt(
        ($("robotMonitorPort") && $("robotMonitorPort").value) || "8056",
        10
      );
      const r = await fetch("/api/robot/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          robot_ip: ip,
          dialect: "ec616",
          robot_tcp_port: tcpPort || 8055,
          monitor_port: monPort || 8056,
        }),
      });
      const data = await r.json();
      if (!r.ok) {
        throw new Error(
          (data.detail && data.detail.message) ||
            (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail))
        );
      }
      robotConnected = true;
      liveSyncBooted = true;
      setRobotLinkPill("warn", "已连接·未使能");
      setRobotPhasePill(data.phase || "OPEN", null);
      await refreshRobotStatus();
      setHealth("ok", "机械臂已连接");
      toast("已连接 " + ip + "（需手动 Arm 才使能）", "ok");
      await resumeLiveJointSync(data.q_rad || null, { fitCamera: true });
      wf({ test: true }, "已连接 · 点 Arm 使能后再写轨迹");
    } catch (err) {
      robotConnected = false;
      liveSyncBooted = false;
      stopJointPoll();
      setRobotLinkPill("fail", "连接失败");
      refreshRobotStatus();
      toast(String(err.message || err), "err");
      setHealth("fail", "连接失败");
    } finally {
      setBusy(false);
    }
  }

  async function disconnectRobot() {
    stopJointPoll();
    lastLiveQ = null;
    liveSyncBooted = false;
    if (ArmViz && ArmViz.clearLiveJoints) ArmViz.clearLiveJoints();
    try {
      await fetch("/api/robot/disconnect", { method: "POST" });
    } catch (_) {}
    robotConnected = false;
    await refreshRobotStatus();
    setRobotLinkPill("warn", "未连接");
    toast("已断开机械臂", "warn");
    refreshCanvas({ keepCamera: true, fitCamera: false });
  }

  async function armRobot() {
    try {
      const r = await fetch("/api/robot/arm", { method: "POST" });
      const data = await r.json();
      if (!r.ok) {
        throw new Error(
          (data.detail && data.detail.message) ||
            (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail))
        );
      }
      setRobotPhasePill(data.phase || "ARMED", null);
      await refreshRobotStatus();
      toast("已 Arm（使能）", "ok");
      setHealth("ok", "已使能");
    } catch (err) {
      toast(String(err.message || err), "err");
      refreshRobotStatus();
    }
  }

  async function disarmRobot() {
    try {
      const r = await fetch("/api/robot/disarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stop: true }),
      });
      const data = await r.json();
      if (!r.ok) {
        throw new Error(
          (data.detail && data.detail.message) ||
            (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail))
        );
      }
      setRobotPhasePill(data.phase || "STOPPED", null);
      await refreshRobotStatus();
      toast("已 Disarm", "warn");
    } catch (err) {
      toast(String(err.message || err), "err");
      refreshRobotStatus();
    }
  }

  async function applyRobotSafetyConfig() {
    const body = {
      reconnect_max: Number(($("reconnectMax") && $("reconnectMax").value) || 2),
      monitor_stale_s: Number(($("monitorStaleS") && $("monitorStaleS").value) || 0.5),
    };
    try {
      const r = await fetch("/api/robot/safety-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(JSON.stringify(data.detail || data));
      await refreshRobotStatus();
      toast("已应用安全参数", "ok");
    } catch (err) {
      toast(String(err.message || err), "err");
    }
  }

  $("btnLoad").addEventListener("click", loadCases);
  $("btnPrepare").addEventListener("click", prepare);
  $("btnRunAll").addEventListener("click", runAll);
  $("btnRobotConnect") &&
    $("btnRobotConnect").addEventListener("click", function () {
      if (robotConnected) return;
      connectRobot();
    });
  $("btnRobotDisconnect") &&
    $("btnRobotDisconnect").addEventListener("click", disconnectRobot);
  $("btnRobotArm") && $("btnRobotArm").addEventListener("click", armRobot);
  $("btnRobotDisarm") && $("btnRobotDisarm").addEventListener("click", disarmRobot);
  $("btnCopyJoints") &&
    $("btnCopyJoints").addEventListener("click", copyCurrentJoints);
  $("btnRobotTorqueProbe") &&
    $("btnRobotTorqueProbe").addEventListener("click", probeRobotTorque);
  $("btnRobotSafetyApply") &&
    $("btnRobotSafetyApply").addEventListener("click", applyRobotSafetyConfig);
  $("btnRobotEstop") &&
    $("btnRobotEstop").addEventListener("click", async function () {
      try {
        const r = await fetch("/api/robot/estop", { method: "POST" });
        const data = await r.json();
        if (!r.ok) throw new Error(JSON.stringify(data.detail || data));
        robotConnected = false;
        liveSyncBooted = false;
        lastLiveQ = null;
        stopJointPoll();
        if (ArmViz && ArmViz.clearLiveJoints) ArmViz.clearLiveJoints();
        if ($("btnRobotEstopClear")) $("btnRobotEstopClear").hidden = false;
        setRobotLinkPill("fail", "急停锁存");
        setRobotPhasePill("FAULT", "ESTOP");
        await refreshRobotStatus();
        setHealth("fail", "软件急停");
        toast("已触发软件急停", "err");
      } catch (err) {
        toast(String(err.message || err), "err");
      }
    });
  $("btnRobotEstopClear") &&
    $("btnRobotEstopClear").addEventListener("click", async function () {
      try {
        await fetch("/api/robot/estop/clear", { method: "POST" });
        if ($("btnRobotEstopClear")) $("btnRobotEstopClear").hidden = true;
        setRobotLinkPill("warn", "未连接");
        setRobotPhasePill("STOPPED", null);
        await refreshRobotStatus();
        toast("已清除急停锁存，可重新连接", "ok");
      } catch (err) {
        toast(String(err.message || err), "err");
      }
    });
  $("btnCancelRunAll") &&
    $("btnCancelRunAll").addEventListener("click", cancelRunAll);
  $("btnTest").addEventListener("click", runSelected);
  document.querySelectorAll(".mid-tabs .tab").forEach((t) => {
    t.addEventListener("click", () => setMidTab(t.dataset.midTab));
  });
  $("recipeSelect") &&
    $("recipeSelect").addEventListener("change", () => {
      recipeId = $("recipeSelect").value;
      resetRecipeSteps();
    });
  $("btnRecipeRunAll") &&
    $("btnRecipeRunAll").addEventListener("click", runRecipeAll);
  $("btnRecipeReset") &&
    $("btnRecipeReset").addEventListener("click", resetRecipeSteps);
  $("btnHistory") &&
    $("btnHistory").addEventListener("click", openHistoryModal);
  $("btnHistoryRefresh") &&
    $("btnHistoryRefresh").addEventListener("click", refreshHistoryList);
  if ($("historyModal")) {
    $("historyModal").addEventListener("click", onHistoryModalClick);
  }
  document.addEventListener("keydown", onHistoryModalKeydown, true);
  window.ArmClientHistory = {
    open: openHistoryModal,
    close: closeHistoryModal,
    refresh: refreshHistoryList,
  };
  $("btnFillDefault").addEventListener("click", async () => {
    if (!selectedOp) return;
    await selectCase(selectedOp);
  });
  $("btnFillSchema").addEventListener("click", () => {
    const c = cases.find((x) => x.key === selectedOp);
    if (!c) return;
    if (c.schema_example !== undefined) {
      setBodyText(c.schema_example, c.docs && c.docs.request_schema);
      setReqTab("form");
    }
  });
  document.querySelectorAll(".result-tabs .tab").forEach((t) => {
    t.addEventListener("click", () => setTab(t.dataset.tab));
  });
  document.querySelectorAll(".req-tabs .tab").forEach((t) => {
    t.addEventListener("click", () => setReqTab(t.dataset.reqTab));
  });
  if ($("btnCopyResultJson")) {
    $("btnCopyResultJson").addEventListener("click", () => {
      copyTextToClipboard(
        ($("rawPane") && $("rawPane").textContent) || "",
        "结果原始 JSON 已复制"
      );
    });
  }
  if ($("btnCopyReqJson")) {
    $("btnCopyReqJson").addEventListener("click", () => {
      const ed = $("bodyEditor");
      copyTextToClipboard((ed && ed.value) || "", "请求原始 JSON 已复制");
    });
  }
  // 「完整结构树」等内联复制：优先 rawPane，否则取最近 pre/json-tree 文本
  document.addEventListener("click", (ev) => {
    const btn = ev.target && ev.target.closest && ev.target.closest("[data-copy-json]");
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    const sel = btn.getAttribute("data-copy-json");
    let text = "";
    if (sel === "rawPane") {
      text = ($("rawPane") && $("rawPane").textContent) || "";
    } else if (sel) {
      const el = document.querySelector(sel);
      text = el ? el.value || el.textContent || "" : "";
    }
    copyTextToClipboard(text, "JSON 已复制");
  });
  ["apiFilter", "apiGroupFilter", "apiFailOnly"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener(id === "apiFilter" ? "input" : "change", () => renderCases());
  });
  $("baseUrl") &&
    $("baseUrl").addEventListener("change", () => {
      persistTargetPrefs();
      $("targetPill").textContent = `目标 ${target().base_url}`;
      fetch("/api/proxy-target", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target()),
      }).catch(function () {});
    });
  $("profileId") &&
    $("profileId").addEventListener("change", function () {
      persistTargetPrefs();
      updateProfileAdapterHint();
      if (!robotConnected) {
        refreshCanvas({ fitCamera: true, keepCamera: false }).catch(function () {});
      }
    });

  if (Ux && Ux.bindShell) {
    Ux.bindShell({
      loadCases: loadCases,
      runSelected: runSelected,
      runDemo: function (tourId) {
        Ux.runGuidedDemo(
          {
            loadCases: loadCases,
            runSelected: runSelected,
            selectOp: selectCase,
            setMidTab: setMidTab,
          },
          tourId
        );
      },
    });
  }

  $("recipeLive") &&
    $("recipeLive").addEventListener("change", () => {
      syncRecipeLiveWarn();
    });
  $("robotIp") &&
    $("robotIp").addEventListener("change", () => {
      persistTargetPrefs();
    });

  initRecipeSelect();
  initVizFold();
  initCanvas();
  refreshRobotStatus();
  setMidTab("recipes");

  loadDefaults()
    .then(loadCases)
    .then(function () {
      if (Ux && Ux.maybeShowFirstRunCoach) Ux.maybeShowFirstRunCoach();
    });
})();
