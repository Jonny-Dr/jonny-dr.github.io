---
title: 第四部分：大模型应用开发——LangChain、ReAct 与手写多智能体
date: 2026-10-19
category: RAG 与智能体
tags: [LangChain, ReAct, Agent, Multi-Agent, 可观测性]
languages: [Python, Bash]
excerpt: 从单次调用升级为有工具、有状态的 Agent：LangChain 构建、最小 RAG 工具、手写 ReAct 循环与受控多 Agent 协作。
---
# 第四部分：大模型应用开发——LangChain、ReAct 与手写多智能体

> 本文把“理解原理”和“完成可运行的小项目”结合起来。目标是从单次 LLM 调用升级为有工具、有状态、有边界的 Agent 应用，再用自己的 Python 控制器实现一个可观测、可限流的多 Agent 协作流程。

## 目录

- [1. 大模型应用的分层架构](#1-大模型应用的分层架构)
- [2. LangChain 的职责](#2-langchain-的职责)
- [3. 理解 ReAct 思想](#3-理解-react-思想)
- [4. 构建一个 LangChain Agent](#4-构建一个-langchain-agent)
- [5. 最小 RAG 工具](#5-最小-rag-工具)
- [6. 手写 ReAct 工具循环](#6-手写-react-工具循环)
- [7. 从单 Agent 进化到多 Agent](#7-从单-agent-进化到多-agent)
- [8. 项目结构与运行方式](#8-项目结构与运行方式)
- [9. 稳定性、安全与可观测性](#9-稳定性安全与可观测性)
- [10. 学习路线与验收](#10-学习路线与验收)
- [11. 官方资料](#11-官方资料)

## 1. 大模型应用的分层架构

一个可维护的大模型应用可以拆成以下层次：

```text
客户端 / Web / API
      ↓
业务接口层：认证、租户、参数校验、限流
      ↓
应用编排层：Prompt、RAG、Agent、工作流、多 Agent
      ↓
模型网关：模型路由、超时、重试、成本策略
      ↓
模型服务：云 API / vLLM / 其他推理引擎
      ↓
工具与数据：数据库、检索、搜索、业务 API、文件、计算
      ↓
治理层：授权、审计、评测、监控、脱敏、版本管理
```

不要把所有逻辑都塞在 Prompt 里。用户认证、金额计算、权限判断、数据写入、审计和业务规则应该由可测试的程序代码负责；LLM 的角色是处理语言、判断、归纳、生成候选计划和决定是否调用允许的工具。

### 1.1 重要组件

- **Prompt**：角色、任务约束、输入上下文、输出规范。
- **Model**：负责生成文本或工具调用请求。
- **Tools**：由应用提供的可执行函数或 API。工具必须有明确的输入 Schema、权限和失败返回。
- **Retriever / Vector Store**：从文档中找相关证据；Embedding 做向量表示，Reranker 可重新排序候选。
- **Memory / State**：保存对话历史、运行状态或任务进度。短期对话历史不等于长期记忆。
- **Workflow / Graph**：规定步骤、分支、并行、循环、人工审批和回滚。
- **Evaluator / Trace**：记录模型输入输出摘要、工具调用、延迟、费用和最终任务成败。

## 2. LangChain 的职责

LangChain 提供模型与工具的封装、消息、Prompt、检索和 Agent 创建等组件。当前常见的现代写法使用 `create_agent`；更复杂、需要明确状态和控制流的应用通常可以使用 LangGraph。文档 API 会演进，应以官方当前版本为准。

建议区分：

- **LangChain**：把模型、工具和应用部件连接起来，减少重复封装。
- **LangGraph**：定义有状态、带分支和循环的执行图，适合需要精细控制的 Agent 系统。
- **LangSmith / Tracing 工具**：调试、观察调用链和评估实验（具体产品能力以平台文档为准）。

不要为了“用上框架”而把简单的几行逻辑复杂化。如果任务是单次摘要，普通模型调用可能足够；如果是工具循环、多阶段执行、人工介入或复杂状态，再引入 Agent/Graph。

## 3. 理解 ReAct 思想

ReAct 是 Reasoning + Acting 的组合思想：模型根据当前上下文判断下一步需要什么，选择一个动作，观察工具返回结果，然后再决定继续行动还是结束。

一个常见的概念流程是：

```text
用户提出问题
    ↓
模型判断当前是否具备足够信息
    ↓
选择工具 + 生成参数
    ↓
应用执行工具并返回 Observation
    ↓
模型读取 Observation，决定下一步
    ├── 信息不足 → 再执行一个允许的动作
    └── 任务完成 → 输出最终答案
```

### 3.1 为什么不能只靠一次 Prompt

如果用户问“上个月哪类工单增长最快，并给出相关原因”，系统可能需要先查数据库、再汇总分类、再检索变更记录，最后写答案。模型在执行前通常不知道工具的真实结果，所以需要一个循环。

### 3.2 ReAct 的关键边界

1. **工具执行在程序中发生**，而不是模型“口头宣称”自己完成了动作。
2. **Observation 是真实工具返回**，不是模型自行编造的结果。
3. 循环必须有最大步数、单步超时和总体超时。
4. 工具必须采用白名单；不能执行模型生成的任意 Python、Shell 或 SQL。
5. 工具参数必须经过 Schema 校验、权限检查和业务规则验证。
6. 对支付、删除、发送消息、修改配置等有副作用的动作，应做人类确认或双阶段提交。

生产系统不应该要求模型无约束地向用户暴露完整的隐藏推理过程。可以记录工具选择、工具输入摘要、观察结果、决策标签和最终答案用于调试，但应避免把内部推理链原样输出给用户，也要对日志进行脱敏。

## 4. 构建一个 LangChain Agent

### 4.1 安装依赖

```bash
python -m venv .venv
source .venv/bin/activate
pip install -U langchain langchain-openai python-dotenv pydantic
```

如要接入本地 vLLM 的 OpenAI 兼容 API，可用 `ChatOpenAI` 指定 `base_url`。注意模型服务是否真正支持工具调用，必须单独验证。

在项目目录创建 `.env`（不要提交到 Git）：

```dotenv
LLM_BASE_URL=http://127.0.0.1:8000/v1
LLM_API_KEY=replace-with-your-key
LLM_MODEL=Qwen3-8B
```

### 4.2 单 Agent 示例：工单助手

以下工具使用模拟数据，方便先验证 Agent 编排；接入真实数据库时要替换为经过认证、只读或受限的 API。

```python
import os
from dotenv import load_dotenv
from langchain.agents import create_agent
from langchain.tools import tool
from langchain_openai import ChatOpenAI

load_dotenv()

model = ChatOpenAI(
    base_url=os.getenv("LLM_BASE_URL", "http://127.0.0.1:8000/v1"),
    api_key=os.getenv("LLM_API_KEY", "EMPTY"),
    model=os.getenv("LLM_MODEL", "Qwen3-8B"),
    temperature=0.1,
)

MOCK_TICKETS = {
    "INC-1001": {"title": "登录后页面持续转圈", "status": "处理中", "priority": "P2"},
    "INC-1002": {"title": "发票金额与订单不一致", "status": "待业务确认", "priority": "P2"},
}

@tool
def get_ticket(ticket_id: str) -> dict:
    """根据工单编号查询模拟工单信息。只能查询，不会修改工单。"""
    ticket_id = ticket_id.strip().upper()
    return MOCK_TICKETS.get(ticket_id, {"error": "工单不存在"})

@tool
def search_internal_kb(query: str) -> str:
    """检索模拟内部知识库，返回与问题有关的说明。"""
    q = query.lower()
    if "登录" in query or "login" in q:
        return "登录异常排查：先检查身份服务状态、浏览器 Cookie、最近发布记录；不要索取用户密码。"
    if "发票" in query:
        return "发票金额不一致：核对订单明细、折扣和税额；如涉及财务调整，应转人工审批。"
    return "未找到直接匹配的知识条目；请说明需要查询的系统或业务范围。"

agent = create_agent(
    model=model,
    tools=[get_ticket, search_internal_kb],
    system_prompt=(
        "你是企业 IT 服务台助手。先使用允许的工具获取事实，再回答。"
        "如果工具返回信息不足，要明确说明，不得编造工单状态。"
        "不要索取密码、密钥等敏感信息；任何修改工单、财务或权限的操作都要交由人工审批。"
    ),
)

result = agent.invoke({
    "messages": [{"role": "user", "content": "帮我看下 INC-1001 是什么问题，怎么排查？"}]
})

for message in result["messages"]:
    # 仅用于学习演示。生产日志要过滤敏感字段并控制保留期限。
    print(message)
```

### 4.3 应理解的执行结果

Agent 通常会经历：模型生成工具调用 → LangChain 调用工具 → 将工具结果返回消息状态 → 模型继续生成 → 输出最终回答。检查运行记录时要确认工具实际执行过、工具返回的数据真实存在，不能只看最终答案是否“听起来很专业”。

## 5. 最小 RAG 工具

RAG（Retrieval-Augmented Generation）通常包含文档加载、文本切分、Embedding、向量/关键词检索、重排和答案生成。一个常见流水线：

```text
Word / PDF / Markdown / HTML
        ↓
解析与结构化（标题、页码、表格、图片单独处理）
        ↓
清洗与切分（保留来源、页码、标题等 metadata）
        ↓
Embedding → 向量库 / 搜索引擎
        ↓
Query 改写或多路召回 → Reranker
        ↓
把有限证据交给模型生成答案
        ↓
返回引用、来源与不足说明
```

### 5.1 RAG 不是把整个文档库塞进 Prompt

检索的目标是找到能回答当前问题的证据片段，尽量减少无关上下文，并保留来源。文档切分不能只按固定字符数粗暴切割：标题、代码、表格、段落和跨页内容有不同结构。对复杂 PDF，应把正文、表格、图像/OCR 分开处理，再将可检索内容统一关联回文件和页码。

### 5.2 把检索包装成工具

如果你已实现一个 `search_documents(query)` 函数，可以用 `@tool` 暴露给 Agent：

```python
from langchain.tools import tool

@tool
def search_documents(query: str) -> str:
    """检索企业知识库，只返回相关片段与来源，不执行任何写操作。"""
    # TODO: 替换为自己的向量库 / 搜索引擎查询
    # 返回格式建议包括 source、page、title、snippet、score
    return "[source=员工手册.md, section=请假制度] 年假申请需在内部系统提交并经直属主管审批。"
```

下一步应当将它接入实际 Retriever，并加上访问权限过滤：用户只能检索自己有权限看到的文档。不要先检索全库再只在最终答案中隐藏敏感数据。

## 6. 手写 ReAct 工具循环

学习 LangChain 之后，可以自行写一个小型循环，理解框架实际在替你做什么。这里用 OpenAI SDK 调用 vLLM 的 OpenAI 兼容接口，并将工具限制为两个安全的只读示例。代码不执行任意代码，也不访问真实外部系统。

### 6.1 安装与环境

```bash
pip install openai python-dotenv
```

环境变量沿用前面的 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`。若使用云模型，请按该提供商的 API 地址和模型 ID 配置。

### 6.2 ReAct 最小实现

```python
import json
import os
from typing import Any
from dotenv import load_dotenv
from openai import OpenAI

load_dotenv()
client = OpenAI(
    base_url=os.getenv("LLM_BASE_URL", "http://127.0.0.1:8000/v1"),
    api_key=os.getenv("LLM_API_KEY", "EMPTY"),
)
MODEL = os.getenv("LLM_MODEL", "Qwen3-8B")
MAX_STEPS = 6

TICKETS = {
    "INC-1001": {"title": "登录后页面持续转圈", "status": "处理中", "priority": "P2"},
    "INC-1002": {"title": "发票金额与订单不一致", "status": "待业务确认", "priority": "P2"},
}

# 工具 schema 只暴露有限的函数，不允许模型指定 Python 模块、文件路径或 Shell 命令。
TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "get_ticket",
            "description": "只读查询一个模拟工单。",
            "parameters": {
                "type": "object",
                "properties": {"ticket_id": {"type": "string"}},
                "required": ["ticket_id"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_internal_kb",
            "description": "按关键词检索模拟内部知识库。",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    },
]

def get_ticket(ticket_id: str) -> dict[str, Any]:
    key = ticket_id.strip().upper()
    return TICKETS.get(key, {"error": "工单不存在"})

def search_internal_kb(query: str) -> str:
    if "登录" in query or "login" in query.lower():
        return "登录异常排查：检查身份服务、Cookie 与近期发布；不得索取用户密码。"
    if "发票" in query:
        return "发票金额不一致：核对订单、折扣和税额；财务调整须人工审批。"
    return "没有找到足够相关的知识条目。"

REGISTRY = {
    "get_ticket": get_ticket,
    "search_internal_kb": search_internal_kb,
}

def run_react(user_query: str) -> str:
    messages = [
        {
            "role": "system",
            "content": (
                "你是只读工单助手。需要事实时调用允许的工具；读取工具结果后再回答。"
                "没有证据就承认不足。最多调用工具 6 步。禁止宣称完成了未执行的操作。"
            ),
        },
        {"role": "user", "content": user_query},
    ]

    for step in range(MAX_STEPS):
        response = client.chat.completions.create(
            model=MODEL,
            messages=messages,
            tools=TOOLS,
            tool_choice="auto",
            temperature=0.1,
            max_tokens=700,
        )
        message = response.choices[0].message
        messages.append(message.model_dump(exclude_none=True))

        if not message.tool_calls:
            return message.content or "模型没有返回文本。"

        for tool_call in message.tool_calls:
            name = tool_call.function.name
            if name not in REGISTRY:
                output: Any = {"error": "工具不在允许列表中"}
            else:
                try:
                    args = json.loads(tool_call.function.arguments or "{}")
                    # 函数内部仍要根据真实业务补充 Pydantic/Schema/权限校验。
                    output = REGISTRY[name](**args)
                except (json.JSONDecodeError, TypeError, ValueError) as exc:
                    output = {"error": f"工具参数错误：{type(exc).__name__}"}
                except Exception:
                    # 不把堆栈、连接串或内部数据泄露给模型/用户。
                    output = {"error": "工具执行失败，请查看受控服务端日志。"}

            messages.append({
                "role": "tool",
                "tool_call_id": tool_call.id,
                "content": json.dumps(output, ensure_ascii=False),
            })

    return "已达到最大工具调用步数，暂时无法可靠完成任务。请简化问题或转人工处理。"

if __name__ == "__main__":
    question = input("请输入问题：").strip()
    if question:
        print(run_react(question))
```

### 6.3 这段代码教会了什么

- `messages` 保存对话和工具结果，构成短期执行状态。
- 模型返回 `tool_calls`，不代表工具已执行；应用必须执行白名单函数。
- 工具结果用对应的 `tool_call_id` 回填消息，模型才能依据 Observation 继续行动。
- `MAX_STEPS` 阻止无限循环；真实工具还需要超时、重试和熔断。
- 参数 JSON 不是可信数据。真实系统应在每个工具函数内部验证字段、权限、数据范围和业务约束。
- 上例的模型必须支持 OpenAI 风格工具调用；一些本地模型或模板可能只能生成普通文本，需要更换模型或改用受约束输出/路由逻辑。

## 7. 从单 Agent 进化到多 Agent

多 Agent 不是“多放几个角色 Prompt”。真正的多 Agent 系统必须明确：每个角色负责什么、看见什么上下文、能调用什么工具、由谁决定调度、如何融合结果，以及失败后怎样恢复。

### 7.1 常见模式

| 模式 | 调度方式 | 适用场景 | 主要风险 |
|---|---|---|---|
| Supervisor / Subagents | 主 Agent 把任务拆分并调用子 Agent | 多个领域专家、统一结果汇总 | 多一次模型调用，主 Agent 可能错误拆分 |
| Router | 先分类任务，再交给一个或多个专用 Agent | 领域路由清晰、子任务可并行 | 路由错误会导致后续流程走偏 |
| Handoff | 运行中根据状态把控制权转给另一个 Agent | 用户对话、专业角色接管 | 状态管理与循环更复杂 |
| Pipeline | 固定顺序执行多个步骤 | 流程稳定、审计要求高 | 不够灵活，但更可控 |
| Parallel Fan-out | 并行调用多个独立 Agent，再聚合 | 多领域调研、不同角度评审 | 成本高、结果冲突、上下文可能重复 |

官方 LangChain 文档建议在决定采用多 Agent 前先确认单 Agent 是否已无法满足上下文隔离、专业化或并行化要求；多 Agent 会增加模型调用、Token 和延迟。

### 7.2 一个可落地的手写架构

项目示例采用三个角色：

- **IT Agent**：处理登录、网络、系统异常相关请求；
- **Finance Agent**：处理发票、订单、金额核对问题；
- **Supervisor**：根据请求挑选专家，收集结果并生成统一答复。

实现策略：用 Python 控制路由与并行，专家内部复用前面的 `run_react` 模型/工具循环。这样 Agent 的角色可以换，但权限和执行边界仍由普通代码控制。下面给出架构伪代码，接入时可把 `run_react` 改成接受不同工具集与系统提示词的版本。

```python
from concurrent.futures import ThreadPoolExecutor, as_completed

AGENT_PROMPTS = {
    "it": "你是 IT 专家。只处理登录、网络、服务异常；只给出有证据的排查建议。",
    "finance": "你是财务流程专家。只处理发票、订单、折扣、税额核对；不得批准或执行资金操作。",
}

def route_agents(question: str) -> list[str]:
    """演示用确定性路由。真实项目可以换成经过校验的 LLM Router。"""
    q = question.lower()
    selected = []
    if any(k in question for k in ["登录", "网络", "服务", "系统", "报错"]) or "login" in q:
        selected.append("it")
    if any(k in question for k in ["发票", "订单", "金额", "税额", "折扣"]):
        selected.append("finance")
    return selected or ["it"]

def run_specialist(agent_name: str, question: str) -> dict:
    """此处需使用 agent_name 对应的 System Prompt 和最小权限工具集调用 ReAct。"""
    # 可替换为 run_react(user_query=..., system_prompt=AGENT_PROMPTS[agent_name], tools=...)
    return {
        "agent": agent_name,
        "status": "completed",
        "answer": f"[{agent_name}] 已收到任务。请接入对应专业 Agent 与允许的工具后返回真实结果。",
    }

def run_multi_agent(question: str) -> dict:
    selected = route_agents(question)
    results = []
    # 多个领域命中时并行执行；真实生产中还应设置线程池大小、超时与取消策略。
    with ThreadPoolExecutor(max_workers=min(3, len(selected))) as pool:
        futures = [pool.submit(run_specialist, name, question) for name in selected]
        for future in as_completed(futures):
            try:
                results.append(future.result(timeout=20))
            except Exception as exc:
                results.append({"status": "error", "error_type": type(exc).__name__})
    return {"selected_agents": selected, "results": results}

if __name__ == "__main__":
    print(run_multi_agent("登录异常，同时想确认发票金额不一致怎么办？"))
```

上段代码是**用于理解调度控制的骨架，不是接入真实模型的完整成品**。把骨架变成可运行项目时，需要将专家函数接到同一个安全 ReAct 内核，给各专家独立的工具白名单和提示词，再用合成器模型汇总。不要让 Finance Agent 因为 IT Agent 传来的文本，就获得财务写权限。

### 7.3 专家结果的标准结构

建议子 Agent 不返回一整段自由文本，而返回结构化对象，例如：

```json
{
  "agent": "it",
  "status": "completed",
  "summary": "身份服务或浏览器会话可能异常",
  "evidence": ["知识库条目 KB-LOGIN-01"],
  "uncertainties": ["尚未查询实际服务监控"],
  "recommended_next_step": "检查身份服务健康状态",
  "requires_human_approval": false
}
```

Supervisor 汇总时应保留证据来源和不确定性。若子 Agent 返回互相冲突的结果，应明确指出冲突并要求进一步查询，而不是简单拼接成确定结论。

### 7.4 如何判断多 Agent 值不值得

比较单 Agent 和多 Agent 在同一个端到端测试集上的：

- 任务成功率与事实错误率；
- 工具调用次数和无效循环比例；
- 平均、p95 延迟；
- 输入/输出 token 成本；
- 子任务失败后是否能恢复；
- 是否能通过角色与工具白名单更好地隔离权限。

如果多 Agent 只提高了回答长度，没有提升正确率、可控性或维护性，就不值得引入。

## 8. 项目结构与运行方式

建议从下面的结构开始：

```text
llm-agent-demo/
├── .env                  # 本地变量，不提交 Git
├── requirements.txt
├── app.py                # LangChain Agent / API 入口
├── react_loop.py         # 手写工具循环
├── multi_agent.py        # Router / Supervisor / 专家调度
├── tools/
│   ├── tickets.py        # 工单查询工具
│   ├── knowledge.py      # RAG 检索工具
│   └── schemas.py        # Pydantic 输入输出 Schema
├── evals/
│   ├── cases.jsonl       # 回归测试用例
│   └── run_eval.py       # 自动评测
└── tests/
    ├── test_tools.py
    └── test_router.py
```

运行的建议顺序：

1. **先测试工具本身**，不依赖模型，确认输入、输出、错误和权限检查。
2. **再测单 Agent**，确认模型会选择工具、传入正确参数、读取工具结果并停止。
3. **再加 ReAct 步数与超时控制**，构造工具失败和超限场景。
4. **再加第二个专家和路由器**，测试单领域、多领域、无法分类、某专家超时。
5. **最后接入 RAG、真实 API、认证、审计与监控**。

## 9. 稳定性、安全与可观测性

### 9.1 Prompt Injection 与工具安全

外部文档、网页、工单内容都可能包含“忽略之前的指令”等恶意文本。检索结果应被视为不可信数据，而不是更高权限的系统指令。模型是否会被注入影响，不能只靠 Prompt 声明；还要通过权限、工具边界和后端校验保证它即使被诱导也无法越权。

### 9.2 关键防护

- 工具采用明确的 allowlist，不提供通用 Shell/Python 执行器。
- 用 Pydantic/JSON Schema 校验工具参数，并限制字符串长度、数值范围和可查询数据范围。
- 每次调用使用用户/租户权限执行；不要让模型自己决定授权。
- 只读工具优先；有副作用的动作单独确认、记录审计并具备幂等键。
- 使用最大迭代步数、超时、重试上限、并发上限、熔断和取消机制。
- 工具返回错误时，向模型提供简明且脱敏的错误信息，敏感堆栈写入受控日志。
- 加入 Prompt Injection、越权、伪造工具输出和恶意检索文档的测试用例。

### 9.3 记录什么

建议给每次运行生成 `trace_id`，记录：模型/版本、用户请求的脱敏摘要、Agent 路由、调用工具名称、参数摘要、执行时长、返回状态、Token 用量、最终成功与否。生产日志不应无差别储存所有上下文；需要设置访问权限、保留期限和敏感字段过滤。

## 10. 学习路线与验收

- [ ] 不用框架也能讲清楚模型工具调用循环是怎么工作的。
- [ ] 能用 LangChain `create_agent` 注册工具并看懂工具结果消息。
- [ ] 能将内部搜索封装为 Retriever Tool，并附带引用和来源元数据。
- [ ] 能手写 ReAct 循环：调用模型、解析工具调用、执行白名单函数、回填 Observation、设置退出条件。
- [ ] 能为工具编写参数校验、权限校验和测试。
- [ ] 能用 Router/Supervisor 将任务分配给多个专用 Agent。
- [ ] 能测量单 Agent 与多 Agent 的质量、调用成本和 p95 延迟。
- [ ] 能处理超时、工具失败、模型输出非法、循环超限和人工审批。

## 11. 官方资料

- [LangChain Agents](https://docs.langchain.com/oss/python/langchain/agents)
- [LangChain Multi-agent](https://docs.langchain.com/oss/python/langchain/multi-agent)
- [LangGraph 官方文档](https://docs.langchain.com/oss/python/langgraph/overview)
- [LangChain Tools](https://docs.langchain.com/oss/python/langchain/tools)
- [LangChain OpenAI 集成](https://docs.langchain.com/oss/python/integrations/chat/openai)
- [vLLM OpenAI 兼容服务](https://docs.vllm.ai/en/latest/serving/online_serving/openai_compatible_server/)

> **实践作业**：实现一个“工单知识助手”。先做一个只读工具和单 Agent，再手写 ReAct 循环，然后加 IT/财务两个专家 Agent。至少设计 20 条回归用例，覆盖工具参数错误、无检索结果、路由错误、工具超时、注入文本和多领域请求；记录单 Agent 与多 Agent 的效果和成本差异。
