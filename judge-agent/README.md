# Judge Agent Benchmark

该项目实现一个可独立运行的 Judge Agent，并比较两种评价架构：

- `joint`：每轮由一个模型调用同时判断 progress、alignment 和 validity。
- `modular`：每轮并行调用 Progress Judge、Alignment Judge 和 Validity Judge。

两种架构均重复三轮。Python负责公式计算、置信度聚合、状态映射、日志和实验统计。

## 安装

在 PowerShell 中运行：

```powershell
cd "Judge_Agent_代码"
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"
```

## 自动验证

```powershell
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\judge-agent.exe validate
```

默认开发集为`data/cases.jsonl`，包含30条受控合成Action记录。标签经过规则化初标和边界案例人工裁决，冻结信息位于`data/dataset_manifest.json`。该数据集用于开发校准，不能替代独立holdout。

## 配置DeepSeek

密钥通过本机安全提示写入 `.env`，不会显示在终端命令历史中：

```powershell
.\scripts\configure_env.ps1
```

默认接口为 `https://api.deepseek.com`，默认模型为 `deepseek-v4-pro`。如果冒烟测试返回模型不存在，两个方案统一改为 OpenClaw 当前使用的 `deepseek-v4-flash`。

## 模型基准测试

先用 `C01` 检查两套架构：

```powershell
.\.venv\Scripts\judge-agent.exe smoke --case-id C01 --mode both
```

接口和输出正常后运行30条完整实验：

```powershell
.\.venv\Scripts\judge-agent.exe benchmark --mode both
```

结果写入 `results/<时间戳>/`：

- `case_results.jsonl`：每条案例的原始输出、分数和准确性。
- `summary.json`：两套方案的准确率、误差、耗时、调用次数和token汇总。
- `failures.jsonl`：API失败或格式错误；没有失败时不会生成。

当前工程默认使用联合版，分项版保留为诊断模式。两种架构的实验结论见单独交付的 `Judge_Agent_实验报告.docx`。

## 对外接口

正式集成使用版本化请求/响应接口：

```python
from judge_agent import JudgeAgent, Settings

judge = JudgeAgent(Settings.from_env().build_client())
response = await judge.evaluate_request(request)
```

JSON进程调用：

```powershell
.\.venv\Scripts\judge-agent.exe evaluate `
  --input examples\input.json `
  --output response.json
```

`evaluate_request`始终返回固定结构的`EvaluationResponse`。成功结果包含评分、状态和下游执行指令；输入或模型错误包含固定错误码及重试建议。

`confidence`描述三轮稳定性和证据覆盖，不直接覆盖内容状态。低置信度通过`confidence_review_recommended`单独暴露，调用方可根据业务风险追加人工复核策略。

完整字段见[接口说明](docs/接口说明.md)，最短交付步骤见[交接说明](交接说明.md)，上下游示例位于`examples/`。
