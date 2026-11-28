/** Schema-driven form that stays in sync with Raw JSON body editor. */
(function (global) {
  function unwrapSchema(schema) {
    if (!schema || typeof schema !== "object") return schema;
    if (schema["x-form-properties"] && !schema.properties) {
      return {
        ...schema,
        type: "object",
        properties: schema["x-form-properties"],
        required: schema["x-form-required"] || schema.required || [],
      };
    }
    if (schema.anyOf || schema.oneOf) {
      const opts = schema.anyOf || schema.oneOf;
      for (const opt of opts) {
        if (opt && opt.type === "null") continue;
        return unwrapSchema(opt);
      }
    }
    return schema;
  }

  function effectiveType(schema) {
    const s = unwrapSchema(schema) || {};
    if (s.type) return s.type;
    if (s.properties) return "object";
    if (s.items) return "array";
    if (Array.isArray(s.enum) && s.enum.length) return typeof s.enum[0];
    return "string";
  }

  function choicesOf(schema, fieldName, liveChoices) {
    const s = unwrapSchema(schema) || {};
    const out = [];
    const push = (x) => {
      if (x == null) return;
      const v = String(x);
      if (!out.includes(v)) out.push(v);
    };
    (s["x-choices"] || []).forEach(push);
    (s.enum || []).forEach(push);
    if (liveChoices && liveChoices[fieldName]) liveChoices[fieldName].forEach(push);
    return out;
  }

  function pathKey(cur, p) {
    return /^\d+$/.test(p) && Array.isArray(cur) ? Number(p) : p;
  }

  function getByPath(obj, path) {
    if (!path) return obj;
    const parts = path.split(".");
    let cur = obj;
    for (const p of parts) {
      if (cur == null || typeof cur !== "object") return undefined;
      cur = cur[pathKey(cur, p)];
    }
    return cur;
  }

  function setByPath(obj, path, value) {
    const parts = path.split(".");
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts[i];
      const key = pathKey(cur, p);
      const next = parts[i + 1];
      const nextIsIndex = /^\d+$/.test(next);
      if (cur[key] == null || typeof cur[key] !== "object") {
        cur[key] = nextIsIndex ? [] : {};
      }
      cur = cur[key];
    }
    const last = parts[parts.length - 1];
    cur[pathKey(cur, last)] = value;
  }

  function deleteByPath(obj, path) {
    const parts = path.split(".");
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (cur == null || typeof cur !== "object") return;
      cur = cur[pathKey(cur, parts[i])];
    }
    if (cur && typeof cur === "object") {
      const last = parts[parts.length - 1];
      if (Array.isArray(cur) && /^\d+$/.test(last)) cur.splice(Number(last), 1);
      else delete cur[last];
    }
  }

  function FormSync(opts) {
    this.formHost = opts.formHost;
    this.editor = opts.editor;
    this.hint = opts.hint;
    this.liveChoices = opts.liveChoices || {};
    this.schema = null;
    this.body = {};
    this.suppress = false;
    this.onChange = opts.onChange || null;

    this.editor.addEventListener("input", () => this._onRawInput());
    this.editor.addEventListener("blur", () => this._onRawInput(true));
  }

  FormSync.prototype.setLiveChoices = function (lc) {
    this.liveChoices = lc || {};
  };

  FormSync.prototype.setSchemaAndBody = function (schema, body) {
    this.schema = schema;
    this.body =
      body && typeof body === "object" && !Array.isArray(body) ? structuredClone(body) : {};
    this._writeRaw(this.body);
    this.render();
  };

  FormSync.prototype.getBody = function () {
    return this.body;
  };

  FormSync.prototype._writeRaw = function (obj) {
    this.suppress = true;
    this.editor.value = JSON.stringify(obj ?? {}, null, 2);
    this.suppress = false;
    if (this.hint) {
      this.hint.textContent = "表单 ↔ Raw 已同步";
      this.hint.className = "sync-hint muted";
    }
  };

  FormSync.prototype._onRawInput = function (forceRebuild) {
    if (this.suppress) return;
    const raw = this.editor.value.trim();
    if (!raw) {
      this.body = {};
      if (this.hint) {
        this.hint.textContent = "空 JSON → {}";
        this.hint.className = "sync-hint muted";
      }
      if (forceRebuild) this.render();
      else this._syncFormControls();
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Body 需为 JSON object");
      }
      this.body = parsed;
      if (this.hint) {
        this.hint.textContent = "Raw → 表单已同步";
        this.hint.className = "sync-hint muted";
      }
      if (forceRebuild) this.render();
      else this._syncFormControls();
      if (this.onChange) this.onChange(this.body);
    } catch (err) {
      if (this.hint) {
        this.hint.textContent = "Raw JSON 无效：" + err;
        this.hint.className = "sync-hint err";
      }
    }
  };

  FormSync.prototype._emitFromForm = function () {
    this._writeRaw(this.body);
    if (this.onChange) this.onChange(this.body);
  };

  FormSync.prototype.render = function () {
    const host = this.formHost;
    host.innerHTML = "";
    const schema = unwrapSchema(this.schema);
    if (!schema || !schema.properties) {
      host.innerHTML =
        '<div class="muted">无结构化 schema，请用 Raw JSON 编辑。</div>';
      return;
    }
    const required = new Set(schema.required || []);
    for (const [name, propSchema] of Object.entries(schema.properties)) {
      host.appendChild(
        this._field(name, propSchema, name, required.has(name), 0)
      );
    }
  };

  FormSync.prototype._syncFormControls = function () {
    // array list UIs need structural rebuild when length changes
    let needRender = false;
    this.formHost.querySelectorAll("[data-array-list]").forEach((box) => {
      const path = box.dataset.path;
      const val = getByPath(this.body, path);
      const n = Array.isArray(val) ? val.length : 0;
      const rows = box.querySelectorAll(".array-row").length;
      if (n !== rows) needRender = true;
    });
    if (needRender) {
      this.render();
      return;
    }

    this.formHost.querySelectorAll("[data-path]").forEach((el) => {
      // dynamic array rows rebuild; fixed vectors keep data-path inputs
      if (el.closest("[data-array-list]:not([data-fixed])")) return;
      const path = el.dataset.path;
      const val = getByPath(this.body, path);
      if (el.tagName === "SELECT") {
        if (el.dataset.bool === "1") {
          el.value = val === true ? "true" : val === false ? "false" : "";
        } else if (val == null) {
          el.value = "";
        } else {
          const s = String(val);
          if (![...el.options].some((o) => o.value === s)) {
            const opt = document.createElement("option");
            opt.value = s;
            opt.textContent = s + " (custom)";
            el.appendChild(opt);
          }
          el.value = s;
        }
      } else if (el.type === "checkbox") {
        el.checked = !!val;
      } else if (el.dataset.json === "1") {
        el.value =
          val == null ? "" : typeof val === "string" ? val : JSON.stringify(val, null, 2);
      } else {
        el.value = val == null ? "" : String(val);
      }
    });

    // sync primitive array row inputs by index
    this.formHost.querySelectorAll("[data-array-list]").forEach((box) => {
      const path = box.dataset.path;
      const val = getByPath(this.body, path);
      if (!Array.isArray(val)) return;
      box.querySelectorAll(".array-row").forEach((row, i) => {
        const control = row.querySelector("[data-array-item]");
        if (!control) return;
        const item = val[i];
        if (control.tagName === "SELECT") {
          control.value = item == null ? "" : String(item);
        } else if (control.dataset.json === "1") {
          control.value =
            item == null ? "" : typeof item === "object" ? JSON.stringify(item, null, 2) : String(item);
        } else {
          control.value = item == null ? "" : String(item);
        }
      });
    });
  };

  FormSync.prototype._field = function (name, schema, path, required, depth) {
    const s = unwrapSchema(schema) || {};
    const t = effectiveType(s);
    const wrap = document.createElement("div");
    wrap.className = "form-field";

    const label = document.createElement("div");
    label.className = "fname";
    label.innerHTML =
      this._escape(name) +
      (required ? '<span class="req">*</span>' : "") +
      (s.description
        ? `<span class="fdesc">${this._escape(s.description)}</span>`
        : "");
    wrap.appendChild(label);

    const choices = choicesOf(s, name, this.liveChoices);

    if (t === "boolean") {
      const sel = document.createElement("select");
      sel.dataset.path = path;
      sel.dataset.bool = "1";
      [
        ["", "（未设置）"],
        ["true", "true"],
        ["false", "false"],
      ].forEach(([v, t]) => {
        const o = document.createElement("option");
        o.value = v;
        o.textContent = t;
        sel.appendChild(o);
      });
      const cur = getByPath(this.body, path);
      sel.value = cur === true ? "true" : cur === false ? "false" : "";
      sel.addEventListener("change", () => {
        if (sel.value === "") deleteByPath(this.body, path);
        else setByPath(this.body, path, sel.value === "true");
        this._emitFromForm();
      });
      wrap.appendChild(sel);
      return wrap;
    }

    if (t === "object" && s.properties) {
      const nested = document.createElement("div");
      nested.className = "form-nested";
      nested.innerHTML = `<div class="fnested-title">${this._escape(name)}</div>`;
      const req = new Set(s.required || []);
      if (getByPath(this.body, path) == null) setByPath(this.body, path, {});
      for (const [cn, cs] of Object.entries(s.properties)) {
        nested.appendChild(
          this._field(cn, cs, path + "." + cn, req.has(cn), depth + 1)
        );
      }
      wrap.appendChild(nested);
      return wrap;
    }

    if (t === "object") {
      const ta = document.createElement("textarea");
      ta.dataset.path = path;
      ta.dataset.json = "1";
      ta.rows = 3;
      const cur = getByPath(this.body, path);
      ta.value = cur == null ? "" : JSON.stringify(cur, null, 2);
      ta.addEventListener("change", () => this._onJsonControl(ta, path, true));
      ta.addEventListener("blur", () => this._onJsonControl(ta, path, true));
      wrap.appendChild(ta);
      return wrap;
    }

    if (t === "array") {
      wrap.appendChild(this._arrayList(name, s, path));
      return wrap;
    }

    // string / number / integer with optional choices
    if (choices.length) {
      const sel = document.createElement("select");
      sel.dataset.path = path;
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = required ? "（请选择）" : "（未设置）";
      sel.appendChild(empty);
      choices.forEach((c) => {
        const o = document.createElement("option");
        o.value = c;
        o.textContent = c;
        sel.appendChild(o);
      });
      const cur = getByPath(this.body, path);
      if (cur != null && !choices.map(String).includes(String(cur))) {
        const o = document.createElement("option");
        o.value = String(cur);
        o.textContent = String(cur) + " (custom)";
        sel.appendChild(o);
      }
      sel.value = cur == null ? "" : String(cur);
      sel.addEventListener("change", () => {
        if (sel.value === "") deleteByPath(this.body, path);
        else if (t === "integer") setByPath(this.body, path, parseInt(sel.value, 10));
        else if (t === "number") setByPath(this.body, path, Number(sel.value));
        else setByPath(this.body, path, sel.value);
        this._emitFromForm();
      });
      wrap.appendChild(sel);
      return wrap;
    }

    const inp = document.createElement("input");
    inp.dataset.path = path;
    if (t === "integer" || t === "number") {
      inp.type = "number";
      if (t === "number") inp.step = "any";
    } else {
      inp.type = "text";
      inp.spellcheck = false;
    }
    const cur = getByPath(this.body, path);
    inp.value = cur == null ? "" : String(cur);
    if (s.default != null && cur == null) inp.placeholder = String(s.default);
    inp.addEventListener("change", () => {
      const v = inp.value;
      if (v === "") deleteByPath(this.body, path);
      else if (t === "integer") setByPath(this.body, path, parseInt(v, 10));
      else if (t === "number") setByPath(this.body, path, Number(v));
      else setByPath(this.body, path, v);
      this._emitFromForm();
    });
    wrap.appendChild(inp);
    return wrap;
  };

  FormSync.prototype._arrayList = function (name, schema, path) {
    const s = unwrapSchema(schema) || {};
    const itemSchema = unwrapSchema(s.items) || {};
    const itemType = effectiveType(itemSchema);
    const itemChoices = choicesOf(itemSchema, name, this.liveChoices);
    let minItems = typeof s.minItems === "number" ? s.minItems : 0;
    let maxItems = typeof s.maxItems === "number" ? s.maxItems : null;
    const dofHint = Number(
      (this.liveChoices && (this.liveChoices._dof || [])[0]) || 0
    );
    if (
      (s["x-joint-vector"] || /^(q|start|goal|seed_q|seed_joints_rad)$/.test(name)) &&
      (itemType === "number" || itemType === "integer") &&
      dofHint > 0
    ) {
      minItems = dofHint;
      maxItems = dofHint;
    }
    const fixedLen =
      (s["x-vector"] || s["x-joint-vector"] || false) &&
      minItems > 0 &&
      maxItems === minItems &&
      minItems <= 16 &&
      (itemType === "number" || itemType === "integer")
        ? true
        : minItems > 0 &&
          maxItems === minItems &&
          minItems <= 6 &&
          (itemType === "number" || itemType === "integer");

    let cur = getByPath(this.body, path);
    if (!Array.isArray(cur)) {
      cur = [];
      setByPath(this.body, path, cur);
    }
    // ensure at least minItems slots
    if (cur.length < minItems) {
      while (cur.length < minItems) cur.push(this._defaultItem(itemSchema, itemType));
      setByPath(this.body, path, cur);
    }
    if (fixedLen && cur.length > minItems) {
      cur = cur.slice(0, minItems);
      setByPath(this.body, path, cur);
    }

    // compact inline vector: xyz / size / rpy
    if (fixedLen) {
      return this._fixedVector(path, minItems, itemType, s);
    }

    const box = document.createElement("div");
    box.className = "array-list";
    box.dataset.arrayList = "1";
    box.dataset.path = path;
    box.dataset.itemType = itemType || "string";

    const rowsHost = document.createElement("div");
    rowsHost.className = "array-rows";
    box.appendChild(rowsHost);

    const rebuildRows = () => {
      const arr = getByPath(this.body, path);
      const list = Array.isArray(arr) ? arr : [];
      rowsHost.innerHTML = "";
      list.forEach((item, index) => {
        rowsHost.appendChild(
          this._arrayRow(path, index, item, itemSchema, itemType, itemChoices)
        );
      });
      if (!list.length) {
        const hint = document.createElement("div");
        hint.className = "array-empty muted";
        hint.textContent = "暂无项，点下方添加。";
        rowsHost.appendChild(hint);
      }
    };

    rebuildRows();

    const actions = document.createElement("div");
    actions.className = "array-actions";

    // quick-add from choices (optional)
    if (itemChoices.length && (itemType === "string" || itemType === "number" || itemType === "integer")) {
      const quick = document.createElement("select");
      quick.className = "array-quick";
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "＋ 从列表添加…";
      quick.appendChild(empty);
      itemChoices.forEach((c) => {
        const o = document.createElement("option");
        o.value = c;
        o.textContent = c;
        quick.appendChild(o);
      });
      quick.addEventListener("change", () => {
        if (!quick.value) return;
        const arr = Array.isArray(getByPath(this.body, path))
          ? [...getByPath(this.body, path)]
          : [];
        let v = quick.value;
        if (itemType === "integer") v = parseInt(v, 10);
        else if (itemType === "number") v = Number(v);
        arr.push(v);
        setByPath(this.body, path, arr);
        quick.value = "";
        rebuildRows();
        this._emitFromForm();
      });
      actions.appendChild(quick);
    }

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn tiny";
    addBtn.textContent = "添加一项";
    addBtn.addEventListener("click", () => {
      const arr = Array.isArray(getByPath(this.body, path))
        ? [...getByPath(this.body, path)]
        : [];
      if (maxItems != null && arr.length >= maxItems) return;
      arr.push(this._defaultItem(itemSchema, itemType));
      setByPath(this.body, path, arr);
      rebuildRows();
      this._emitFromForm();
    });
    actions.appendChild(addBtn);
    box.appendChild(actions);

    // expose rebuild for row remove
    box._rebuild = rebuildRows;
    return box;
  };

  FormSync.prototype._fixedVector = function (path, len, itemType, schema) {
    const box = document.createElement("div");
    box.className = "array-list vector-row";
    box.dataset.arrayList = "1";
    box.dataset.path = path;
    box.dataset.fixed = "1";

    const leaf = path.split(".").pop() || "";
    let labels = null;
    if (/xyz/i.test(leaf)) labels = ["x", "y", "z"];
    else if (/rpy/i.test(leaf)) labels = ["r", "p", "y"];
    else if (/size/i.test(leaf)) labels = ["sx", "sy", "sz"];
    else if (/^(q|start|goal|seed_q|seed_joints_rad)$/i.test(leaf))
      labels = Array.from({ length: len }, (_, i) => `j${i + 1}`);

    const row = document.createElement("div");
    row.className = "vector-inputs";

    const ensure = () => {
      let arr = getByPath(this.body, path);
      if (!Array.isArray(arr)) arr = [];
      while (arr.length < len) arr.push(0);
      if (arr.length > len) arr = arr.slice(0, len);
      setByPath(this.body, path, arr);
      return arr;
    };
    ensure();

    for (let i = 0; i < len; i++) {
      const cell = document.createElement("label");
      cell.className = "vector-cell";
      if (labels && labels[i]) {
        const tip = document.createElement("span");
        tip.className = "vector-lab";
        tip.textContent = labels[i];
        cell.appendChild(tip);
      }
      const inp = document.createElement("input");
      inp.type = "number";
      inp.step = "any";
      inp.dataset.path = `${path}.${i}`;
      inp.dataset.arrayItem = "1";
      const arr = getByPath(this.body, path) || [];
      inp.value = arr[i] == null ? "0" : String(arr[i]);
      inp.addEventListener("change", () => {
        const next = ensure();
        const n =
          itemType === "integer" ? parseInt(inp.value, 10) : Number(inp.value);
        next[i] = Number.isNaN(n) ? 0 : n;
        setByPath(this.body, path, next);
        this._emitFromForm();
      });
      inp.addEventListener("input", () => {
        if (inp.value === "" || inp.value === "-" || inp.value === "." || inp.value === "-.")
          return;
        const next = ensure();
        const n =
          itemType === "integer" ? parseInt(inp.value, 10) : Number(inp.value);
        if (Number.isNaN(n)) return;
        next[i] = n;
        setByPath(this.body, path, next);
        this.suppress = true;
        this.editor.value = JSON.stringify(this.body ?? {}, null, 2);
        this.suppress = false;
        if (this.onChange) this.onChange(this.body);
      });
      cell.appendChild(inp);
      row.appendChild(cell);
    }
    box.appendChild(row);
    if (schema && schema.description) {
      const hint = document.createElement("div");
      hint.className = "array-empty muted";
      hint.textContent = schema.description;
      box.appendChild(hint);
    }
    return box;
  };

  FormSync.prototype._defaultItem = function (itemSchema, itemType) {
    const s = unwrapSchema(itemSchema) || {};
    if (s.default != null && typeof s.default !== "object") return s.default;
    if (Array.isArray(s.default)) return structuredClone(s.default);
    if (itemType === "object" || s.properties || s["x-form-properties"]) {
      const props = s.properties || s["x-form-properties"] || {};
      const obj = {};
      for (const [k, ps] of Object.entries(props)) {
        const ups = unwrapSchema(ps) || {};
        const pt = effectiveType(ups);
        if (ups.default != null) {
          obj[k] = structuredClone(ups.default);
          continue;
        }
        if (pt === "boolean") obj[k] = ups.default === true;
        else if (pt === "integer" || pt === "number") obj[k] = 0;
        else if (pt === "array") {
          const min = typeof ups.minItems === "number" ? ups.minItems : 0;
          const itemT = effectiveType(unwrapSchema(ups.items) || {});
          const fill =
            itemT === "number" || itemT === "integer" ? 0 : itemT === "boolean" ? false : "";
          obj[k] = Array.from({ length: min }, () => fill);
        } else if (pt === "object") {
          obj[k] = this._defaultItem(ups, "object");
        } else obj[k] = "";
      }
      return obj;
    }
    if (itemType === "integer" || itemType === "number") return 0;
    if (itemType === "boolean") return false;
    return "";
  };

  FormSync.prototype._arrayRow = function (
    path,
    index,
    item,
    itemSchema,
    itemType,
    itemChoices
  ) {
    const row = document.createElement("div");
    row.className = "array-row";
    row.dataset.index = String(index);

    const idx = document.createElement("span");
    idx.className = "array-idx";
    idx.textContent = String(index);
    row.appendChild(idx);

    const s = unwrapSchema(itemSchema) || {};
    const isObject =
      itemType === "object" || !!(s.properties || s["x-form-properties"]);

    if (isObject) {
      const nested = document.createElement("div");
      nested.className = "array-item-obj form-nested";
      const props = s.properties || s["x-form-properties"] || {};
      const req = new Set(s.required || s["x-form-required"] || []);
      if (item == null || typeof item !== "object" || Array.isArray(item)) {
        item = this._defaultItem(itemSchema, "object");
        const arr = [...(getByPath(this.body, path) || [])];
        arr[index] = item;
        setByPath(this.body, path, arr);
      }
      for (const [cn, cs] of Object.entries(props)) {
        nested.appendChild(
          this._field(cn, cs, `${path}.${index}.${cn}`, req.has(cn), 1)
        );
      }
      // object fields write via setByPath on path.0.name — but body array
      // needs path "start.0" style. Our setByPath uses dot keys, so
      // path.index.key works if we treat numeric segments as object keys —
      // for arrays we must use a specialized setter. Patch: use array index aware set.
      row.appendChild(nested);
    } else if (itemChoices.length) {
      const sel = document.createElement("select");
      sel.dataset.arrayItem = "1";
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "（选择）";
      sel.appendChild(empty);
      itemChoices.forEach((c) => {
        const o = document.createElement("option");
        o.value = c;
        o.textContent = c;
        sel.appendChild(o);
      });
      if (item != null && !itemChoices.map(String).includes(String(item))) {
        const o = document.createElement("option");
        o.value = String(item);
        o.textContent = String(item) + " (custom)";
        sel.appendChild(o);
      }
      sel.value = item == null ? "" : String(item);
      sel.addEventListener("change", () => {
        this._setArrayItem(path, index, this._coerce(sel.value, itemType), itemType);
      });
      row.appendChild(sel);
    } else {
      const inp = document.createElement("input");
      inp.dataset.arrayItem = "1";
      if (itemType === "integer" || itemType === "number") {
        inp.type = "number";
        if (itemType === "number") inp.step = "any";
      } else {
        inp.type = "text";
        inp.spellcheck = false;
      }
      inp.value = item == null ? "" : String(item);
      inp.addEventListener("change", () => {
        this._setArrayItem(path, index, inp.value, itemType);
      });
      inp.addEventListener("input", () => {
        if (itemType === "integer" || itemType === "number") {
          if (inp.value === "" || inp.value === "-" || inp.value === "." || inp.value === "-.")
            return;
          const n =
            itemType === "integer" ? parseInt(inp.value, 10) : Number(inp.value);
          if (Number.isNaN(n)) return;
        }
        this._setArrayItem(path, index, inp.value, itemType, true);
      });
      row.appendChild(inp);
    }

    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "btn tiny danger";
    rm.textContent = "删除";
    rm.addEventListener("click", () => {
      const arr = Array.isArray(getByPath(this.body, path))
        ? [...getByPath(this.body, path)]
        : [];
      arr.splice(index, 1);
      setByPath(this.body, path, arr);
      // rebuild whole form array section via parent render for correct indices
      this.render();
      this._emitFromForm();
    });
    row.appendChild(rm);
    return row;
  };

  FormSync.prototype._coerce = function (raw, itemType) {
    if (raw === "" || raw == null) return itemType === "number" || itemType === "integer" ? 0 : "";
    if (itemType === "integer") return parseInt(raw, 10);
    if (itemType === "number") return Number(raw);
    if (itemType === "boolean") return raw === true || raw === "true";
    return raw;
  };

  FormSync.prototype._setArrayItem = function (path, index, raw, itemType, soft) {
    const arr = Array.isArray(getByPath(this.body, path))
      ? [...getByPath(this.body, path)]
      : [];
    while (arr.length <= index) arr.push(this._defaultItem({}, itemType));
    arr[index] = this._coerce(raw, itemType);
    setByPath(this.body, path, arr);
    if (!soft) this._emitFromForm();
    else {
      // soft: update raw without losing focus / rebuild
      this.suppress = true;
      this.editor.value = JSON.stringify(this.body ?? {}, null, 2);
      this.suppress = false;
      if (this.hint) {
        this.hint.textContent = "表单 ↔ Raw 已同步";
        this.hint.className = "sync-hint muted";
      }
      if (this.onChange) this.onChange(this.body);
    }
  };

  FormSync.prototype._onJsonControl = function (el, path, asObject) {
    const raw = el.value.trim();
    if (!raw) {
      deleteByPath(this.body, path);
      this._emitFromForm();
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      setByPath(this.body, path, parsed);
      if (this.hint) {
        this.hint.textContent = "表单 ↔ Raw 已同步";
        this.hint.className = "sync-hint muted";
      }
      this._emitFromForm();
    } catch (err) {
      if (this.hint) {
        this.hint.textContent = `${path} JSON 无效：${err}`;
        this.hint.className = "sync-hint err";
      }
    }
  };

  FormSync.prototype._escape = function (s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  };

  global.ArmClientFormSync = FormSync;
})(window);
