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
    });
    if (Ux.syncTargetDocsLinks) Ux.syncTargetDocsLinks($("baseUrl").value.trim());
  }

  function setBusy(on) {
    busy = on;
    ["btnLoad", "btnPrepare", "btnRunAll", "btnTest", "btnFillDefault", "btnFillSchema"].forEach(
      (id) => {
        const el = $(id);
        if (el) el.disabled = on;
      }
    );
    document.querySelectorAll(".case-row .btn.tiny").forEach((b) => {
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
    const port =
      meta.primary_port != null && meta.primary_port !== ""
        ? ":" + meta.primary_port
        : "";
    const ip = meta.robot_ip ? meta.robot_ip + port : "（未写 IP）";
    hint.hidden = false;
    hint.textContent = "已绑定 adapter：" + meta.adapter_id + " · " + ip;
  }

  function syncProfileSelect(preferred) {
    const sel = $("profileId");
    if (!sel) return;
    const meta = profileMetaList();
    const keep = preferred || sel.value || "demo_6r";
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

  function visualizePayload(payload, call) {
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
    }

    let html = `<div class="viz-chips">${chips.join("")}</div>`;

    // prefer tabular views for common list fields
    if (payload && typeof payload === "object") {
      for (const key of ["adapters", "algorithms", "profiles", "commands", "nominal", "measured", "frames", "samples", "runs", "results"]) {
        if (Array.isArray(payload[key]) && payload[key].length) {
          html += tableFromArray(payload[key], key);
        }
      }
      if (payload.trajectory && Array.isArray(payload.trajectory.samples)) {
        html += tableFromArray(payload.trajectory.samples, "trajectory.samples");
      }
      if (Array.isArray(payload.path) && payload.path.length && Array.isArray(payload.path[0])) {
        html += tableFromArray(
          payload.path.map((q, i) => {
            const row = { i };
            q.forEach((v, j) => {
              row[`q${j}`] = v;
            });
            return row;
          }),
          "path"
        );
      }
    }

    html += `<div class="subhead">结构树</div><div class="json-tree">${renderTree(
      payload
    )}</div>`;
    return html;
  }

  function showResult(op, stepResult, full) {
    const call = stepResult && stepResult.call;
    const payload =
      call && call.response_json != null
        ? call.response_json
        : call && call.response_text
          ? { text: call.response_text, content_type: call.content_type }
          : stepResult;
    $("vizPane").innerHTML = visualizePayload(payload, call);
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
      if (d.timeout_s) $("timeoutS").value = d.timeout_s;
      if (typeof d.include_shutdown === "boolean")
        $("includeShutdown").checked = d.include_shutdown;
      $("targetPill").textContent = `目标 ${$("baseUrl").value || ""}`;
      persistTargetPrefs();
    } catch (_) {}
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

  $("btnLoad").addEventListener("click", loadCases);
  $("btnPrepare").addEventListener("click", prepare);
  $("btnRunAll").addEventListener("click", runAll);
  $("btnCancelRunAll") &&
    $("btnCancelRunAll").addEventListener("click", cancelRunAll);
  $("btnTest").addEventListener("click", runSelected);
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
  ["apiFilter", "apiGroupFilter", "apiFailOnly"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener(id === "apiFilter" ? "input" : "change", () => renderCases());
  });
  $("baseUrl") &&
    $("baseUrl").addEventListener("change", () => {
      persistTargetPrefs();
      $("targetPill").textContent = `目标 ${target().base_url}`;
    });
  $("profileId") &&
    $("profileId").addEventListener("change", function () {
      persistTargetPrefs();
      updateProfileAdapterHint();
    });

  if (Ux && Ux.bindShell) {
    Ux.bindShell({
      loadCases: loadCases,
      runSelected: runSelected,
      runDemo: function () {
        Ux.runGuidedDemo({
          loadCases: loadCases,
          runSelected: runSelected,
          selectOp: selectCase,
        });
      },
    });
  }

  loadDefaults()
    .then(loadCases)
    .then(function () {
      if (Ux && Ux.maybeShowFirstRunCoach) Ux.maybeShowFirstRunCoach();
    });
})();
