---
title: 第二部分：LLM 架构
date: 2026-10-22
category: Transformer 与模型架构
tags: [Decoder-only, MoE, LLaMA, DeepSeek, MLA]
excerpt: 按序列骨架、参数激活与注意力设计拆解 LLM 架构，对照 LLaMA、ChatGLM、Baichuan、BLOOM、DeepSeek 等家族与选型流程。
---
# 第二部分：LLM 架构

> 本章主题：Decoder-only、Dense、MoE、LLaMA、ChatGLM、Baichuan、BLOOM、DeepSeek  
> 目标：先建立架构分类，再认识典型模型家族；避免把某一代模型的实现细节套用到整个家族。

## 1. 架构的几个观察维度

讨论 LLM 架构时，至少要分清以下几层：

1. **序列骨架**：Encoder-only、Encoder-Decoder、Decoder-only。
2. **参数激活方式**：Dense（稠密）或 MoE（混合专家）。
3. **注意力设计**：MHA、MQA、GQA、MLA，及其位置编码与 Cache 方案。
4. **训练和对齐**：预训练目标、指令微调、偏好优化、推理训练等。
5. **输入输出模态**：纯文本、多模态、工具调用、结构化输出等。

模型名称不是精确的架构定义。同一家族不同版本可能替换上述某些组件；选型时应核对具体 checkpoint 的模型卡、配置、技术报告和许可证。

## 2. Decoder-only：生成式 LLM 的主流骨架

Decoder-only Transformer 使用因果自注意力：位置 `t` 只能读取 `0...t` 的 token。预训练通常采用下一 token 预测，给定前文预测下一个 token 的概率。

\[
P(x_1,\ldots,x_T)=\prod_{t=1}^{T}P(x_t\mid x_{<t})
\]

优点包括训练数据构造相对统一、可自然进行自回归生成，以及通过同一文本接口处理续写、问答、摘要、代码等任务。缺点是生成通常逐 token 进行；输入很长时还会受到上下文成本和注意力计算影响。

### 和其他骨架比较

| 架构 | 典型用途 | 信息访问方式 | 常见限制 |
|---|---|---|---|
| Encoder-only | 分类、检索向量、理解任务 | 双向编码输入 | 直接自回归生成不是其原生强项 |
| Encoder-Decoder | 翻译、输入到输出转换 | Encoder 读全输入，Decoder 自回归并交叉注意 Encoder | 结构与服务路径更复杂一些 |
| Decoder-only | 开放式生成、对话、代码、工具调用 | 因果注意力 | 自回归输出延迟，长上下文成本较高 |

这是一种总体比较，不表示某类结构只能用于表中列出的任务。

## 3. Dense：每个 token 经过稠密网络

Dense 模型在每层通常对每个 token 执行同一组 FFN 参数。参数利用路径直接，模型实现、权重切分和推理部署相对简单；随着模型变大，单次 token 需要访问大量参数，计算、显存带宽和权重存储成为主要成本。

“参数量大”并不自动意味着响应更好；数据质量、训练 token 数、训练方式、推理配置和实际任务也会影响效果。

## 4. MoE：把 FFN 扩展成专家集合

MoE 通常将部分 FFN 替换为多个专家网络，并用 Router 为每个 token 选择 Top-K 个专家。模型总参数可以很大，但单个 token 只经过其中一部分专家，因此有机会在一定计算量下扩展参数容量。

```mermaid
flowchart TD
    X[Token 隐状态] --> R[Router / Gate]
    R --> T[Top-K 专家选择]
    T --> E1[专家 1]
    T --> E2[专家 2]
    T --> E3[专家 3]
    T --> EN[其他专家]
    E1 --> M[按路由权重合并]
    E2 --> M
    E3 --> M
    EN --> M
    M --> Y[输出隐状态]
```

### MoE 的工程账本

**收益：**总参数容量增加时，不必让每个 token 激活全部专家。  
**代价：**Router 要学会分配 token；专家的流量可能不均；跨 GPU 的专家并行会引入通信；部署时也要存储或加载大量未同时激活的权重。

因此“激活参数较少”不等于“显存只需要存激活参数”，也不等于延迟一定低于同质量 Dense 模型。实际效果依赖专家布局、批量、并行策略和服务负载。

## 5. LLaMA 家族：以开源权重和简洁 Decoder 架构著称

LLaMA 系列推动了研究社区围绕高质量数据、模型缩放和开放权重的持续探索。早期 LLaMA 技术报告讨论了使用公开数据训练高性能基础模型的可行性；后续代际在数据、规模、上下文、指令对齐及多模态能力等方面持续演进。

常见设计要点（需要逐版本核对）：

- Decoder-only Transformer。
- 常见现代实现使用 RMSNorm、RoPE 和门控 FFN（例如 SwiGLU）。
- 后续型号或特定规模可能使用 GQA 等 KV 头共享设计。
- 预训练模型与 Instruct/Chat 模型的训练目标和对话表现不同。

**学习重点：**把它当作理解现代 Decoder-only LLM 结构的良好参照，而不是假定所有 LLaMA 版本都使用完全相同的参数配置或许可条款。

## 6. ChatGLM：中文对话模型家族案例

ChatGLM 是一个不断演进的中文及多语言对话模型家族，版本之间在骨干架构、上下文长度、训练数据和推理代码方面可能有明显差异。早期版本与后续 ChatGLM2/3、GLM-4 系列不能简单看成同一配置。

分析具体版本时建议核对：

- 采用何种 Transformer 变体、位置编码和注意力设计；
- tokenizer、对话模板、特殊 token 和停止条件；
- 最大上下文长度以及长上下文扩展方式；
- 许可证、权重使用范围、商用条款；
- 官方推理代码与通用模型库的兼容性。

工程上，正确的 tokenizer 和 chat template 往往与模型权重同样重要。模板不匹配可能导致回答格式、工具调用或停止行为异常。

## 7. Baichuan：中文模型家族案例

Baichuan 系列包含不同阶段的基础模型和对话模型。Baichuan2 等技术报告讨论了中文、英文以及代码等数据能力；不同型号的规模、上下文和架构配置有差异。

实践时重点关注数据与评测，而不仅是模型名：中文知识问答、长文本理解、代码能力、英文表现、对话服从性、安全性，可能呈现不同的能力曲线。上线前需检查具体权重的许可证、词表、推理依赖、量化质量和业务评测结果。

## 8. BLOOM：多语言协作训练的开源案例

BLOOM 是 BigScience 协作项目推出的大规模多语言语言模型。它的代表性不仅在参数规模，也在于多语言数据覆盖、开放研究协作和训练过程的透明记录。

理解 BLOOM 时可以关注：

- 多语言数据分布会影响不同语言和任务上的效果；
- tokenizer 的词表覆盖与分词方式影响有效 token 长度；
- 公开模型并不自动意味着没有使用限制，仍需阅读对应许可证和责任使用说明；
- 早期架构选择不能直接代表今天所有多语言模型的最佳实践。

## 9. DeepSeek：MoE、MLA 与推理训练的代表案例

DeepSeek 也不是单一结构。不同世代的模型在 Dense/MoE、注意力、训练目标以及对齐方法上存在差别。

以 DeepSeek-V2/V3 系列的公开技术资料为例，相关设计包含 **Multi-head Latent Attention（MLA）**、DeepSeekMoE、负载均衡改进以及 Multi-Token Prediction（MTP）等思路。DeepSeek-V3 技术报告公开的数据包括总参数约 671B、每个 token 激活参数约 37B；这些数字描述的是该具体版本，不应泛化为所有 DeepSeek 模型。后续推理模型的强化学习方案与基座模型的架构是两个不同维度。

学习 DeepSeek 时建议拆开研究：

1. **网络结构**：Dense 还是 MoE？注意力与 KV Cache 如何设计？
2. **训练过程**：预训练数据和规模如何？是否使用 SFT、RL、MTP 等阶段？
3. **推理服务**：显存占用由总权重、KV Cache、量化方式和并行布局共同决定。
4. **模型版本**：V2、V3、R1 及后续版本不应混用参数和训练描述。

**Multi-head Latent Attention（MLA，多头隐注意力 / 多头潜在注意力）**

MLA 是 DeepSeek-V2 提出的低秩联合 KV 压缩注意力，把 KV 的语义内容压缩进共享低维潜向量，推理只缓存潜向量；位置 RoPE 单独解耦。利用线性代数重排，避免显式恢复全部历史 K/V，极大降低 KV Cache 显存和带宽压力；和 GQA 的头共享不同，MLA 每个头拥有独立上投影，同等压缩下模型效果更好，代价是 prefill 计算量增加、实现复杂。

**Multi-Token Prediction（MTP，多 Token 预测）**

MTP（Multi-Token Prediction）是 DeepSeek-V3 采用的链式多步预测目标，主干 Transformer 不变，堆叠 D 级因果 MTP 模块，在训练时同时预测未来连续多个 token，使用 teacher forcing 把前一步真值 embedding 传入下一级 MTP 模块，增加稠密监督信号，提升样本效率与推理规划能力；推理时 MTP 模块充当内置 draft，实现自投机解码，不用额外草稿模型，显著提升吞吐。MTP 和 MLA 是互补技术：MLA 压 KV Cache 带宽显存，MTP 减少解码前向次数。

|                | MLA                         | MTP                                           |
| -------------- | --------------------------- | --------------------------------------------- |
| 全称           | Multi-head Latent Attention | Multi-Token Prediction                        |
| 定位           | 注意力结构、KV Cache 压缩   | 训练目标 + 内置投机 draft                     |
| 核心解决       | KV Cache 显存、HBM 带宽瓶颈 | 自回归解码串行慢、训练监督稀疏                |
| 作用时机       | Prefill & Decode 全程生效   | 训练阶段做辅助 loss；Decode 阶段做 spec draft |
| 提速逻辑       | 减少 KV 缓存读取带宽        | 一次校验一串 token，减少主模型前向次数        |
| 是否改变注意力 | 是，改造 KV 通路、解耦 RoPE | 否，注意力本身不变，在输出侧加分支            |

## 10. 总体对照表

| 家族/概念        | 主要学习价值          | 关注点                      | 不应做的推断         |
| ------------ | --------------- | ------------------------ | -------------- |
| Decoder-only | 生成模型的基本序列骨架     | 因果掩码、下一 token 预测         | 不代表所有任务只能生成    |
| Dense        | 简化的参数激活路径       | 权重计算、内存带宽、单卡适配           | 参数量不能直接等同能力    |
| MoE          | 稀疏激活与参数容量扩展     | Router、负载均衡、专家通信         | 激活参数少不等于存储少    |
| LLaMA        | 现代 Decoder 架构参照 | RMSNorm、RoPE、门控 FFN、版本差异 | 不能把一代配置套用所有版本  |
| ChatGLM      | 中文对话和模型适配案例     | 模板、词表、上下文、版本兼容           | 名称相同不等于推理实现相同  |
| Baichuan     | 中文模型训练和能力比较     | 数据、中文评测、许可               | 不能只凭榜单决定生产选型   |
| BLOOM        | 多语言开放研究案例       | 语言覆盖、tokenizer、治理        | 开放权重不等于没有条款    |
| DeepSeek     | MoE、MLA、推理训练案例  | 版本区分、KV 压缩、训练流程          | 某版本的数字不适用于所有版本 |

## 11. 模型选型的工程流程

```mermaid
flowchart TD
    A[明确业务任务与数据合规] --> B[筛选许可证与部署条件]
    B --> C[核对架构、上下文、语言和模态]
    C --> D[用同一数据集做质量评测]
    D --> E[测试延迟、吞吐、显存和成本]
    E --> F[灰度上线与持续评估]
    F --> G{是否达到业务门槛?}
    G -->|否| H[调整模型、检索、提示词或微调]
    H --> D
    G -->|是| I[监控与版本治理]
```

## 参考资料

1. [LLaMA: Open and Efficient Foundation Language Models](https://arxiv.org/abs/2302.13971)。
2. [The Llama 3 Herd of Models](https://arxiv.org/abs/2407.21783)。
3. [BLOOM: A 176B-Parameter Open-Access Multilingual Language Model](https://arxiv.org/abs/2211.05100)。
4. [Baichuan 2: Open Large-scale Language Models](https://arxiv.org/abs/2309.10305)。
5. [ChatGLM: A Family of Large Language Models](https://arxiv.org/abs/2406.12793)（请以官方实际可用的版本报告为准）。
6. [DeepSeek-V3 Technical Report](https://arxiv.org/abs/2412.19437) 与 [官方仓库](https://github.com/deepseek-ai/DeepSeek-V3)。
