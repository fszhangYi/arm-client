# arm-client

同级于 `arm` 的 API 验证控制台：用与 arm-planner 相同的 FastAPI + 深色静态 UI 架构，对 `http://127.0.0.1:7050` 上全部 HTTP API 做有序冒烟与 OpenAPI 覆盖对照。

## 启动

先启动 arm（`:7050`），再：

```bat
start_web.bat
```

浏览器打开 `http://127.0.0.1:7051/`。

CLI：

```bat
call env_python.bat
set PYTHONPATH=src
python -m arm_client catalog
python -m arm_client validate
python -m arm_client validate --json --out report.json
python -m arm_client web --port 7051
```

## 能力

- **Per-API 单测**：每个 OpenAPI 操作一颗 **Test**；带官方 summary/description/字段说明
- **手填参数**：POST/PUT 可编辑 Body JSON，支持 path/query 参数；可「填入默认」或「按 Schema 示例」
- **结果双视图**：可视化（摘要芯片 / 表格 / 结构树）+ Raw JSON
- **准备工作区** / **全部单测** / OpenAPI 覆盖对照（`shutdown` 默认拦截）

配置见 `config/client.yaml`。
