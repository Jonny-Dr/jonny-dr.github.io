---
title: 第一部分：Transformer 基础
date: 2026-10-22
category: Transformer 与模型架构
tags: [Transformer, Attention, MHA, RoPE, RMSNorm]
excerpt: 建立 Decoder-only Block 的整体图景，讲清 Attention、MHA、RoPE、FFN、GeGLU 与 RMSNorm 各自负责什么。
---
# 第一部分：Transformer 基础

> 本章主题：Transformer、Attention、MHA、RoPE、FFN、GeGLU、RMSNorm  
> 目标：理解一个 Decoder-only Transformer Block 中，信息如何被读取、混合和变换。

## 1. 先建立整体图景

大语言模型不会直接理解原始字符串。文本先经过 tokenizer，变成 token ID；Embedding 把 ID 映射成向量；Transformer 多层处理这些向量；最后输出层把隐状态映射为词表上的分数（logits），再转成下一个 token 的概率分布。

```mermaid
flowchart TD
    A[输入文本] --> B[Tokenizer]
    B --> C[Token IDs]
    C --> D[Embedding]
    D --> E[Transformer Block × N]
    E --> F[LM Head / Logits]
    F --> G[概率分布]
    G --> H[选择下一个 Token]
```

这里的“理解”是对训练数据中统计规律和任务模式的参数化建模，不表示模型天然拥有事实核验能力。输出仍可能出错。

## 2. Transformer 是什么

Transformer 最初由 2017 年论文 *Attention Is All You Need* 提出。它不再像 RNN 那样按时间步逐 token 递推，而是使用 Attention 让序列中的位置直接交换信息，因此训练阶段可以并行处理多个 token。经典 Transformer 包含 Encoder 和 Decoder；现代文本生成 LLM 常用 **Decoder-only** 结构，并通过因果掩码保证当前位置只能读取自己和之前的 token。

一个常见的 Pre-Norm Decoder Block 可以概括为：

```mermaid
flowchart TD
    X[输入隐状态 x] --> N1[RMSNorm]
    N1 --> A[因果自注意力]
    A --> R1[残差相加]
    X --> R1
    R1 --> N2[RMSNorm]
    N2 --> F[FFN / GeGLU / SwiGLU]
    F --> R2[残差相加]
    R1 --> R2
    R2 --> Y[输出隐状态]
```

不同实现可能把 LayerNorm 换成 RMSNorm、把标准 FFN 换成 SwiGLU/GeGLU、把 MHA 换成 GQA 或 MLA。上图表达的是典型的数据流，不是所有模型的逐字实现。

## 3. Attention：让 token 按内容读取信息

对输入矩阵 `X`，通过可学习矩阵获得 Query、Key、Value：

\[
Q=XW_Q,\quad K=XW_K,\quad V=XW_V
\]

- **Query（Q）**：当前位置想找什么信息。
- **Key（K）**：每个位置可被匹配的特征。
- **Value（V）**：匹配到以后要聚合的内容。

Scaled Dot-Product Attention：

\[
\mathrm{Attention}(Q,K,V)=\mathrm{softmax}\left(\frac{QK^T}{\sqrt{d_k}}+M\right)V
\]

其中 `d_k` 是每个 Key 头的维度，除以 \(\sqrt{d_k}\) 用来控制点积的数值尺度；`M` 是掩码。因果掩码会把未来位置的分数设成负无穷，使 Softmax 后对应概率为 0。

### 一个直观例子

句子“把书放在桌子上，因为它很稳”。模型预测“它”后面的内容时，会综合此前多个 token 的信息。Attention 分数决定当前 token 从哪些位置读取多少信息。Attention 权重不是严格的人类解释，也不保证总是能准确对应某种语义关系。

### 计算与代价

如果序列长度为 `T`，标准全注意力需要形成 token 两两交互关系，注意力矩阵的计算与中间状态通常随 `T²` 增长。因此长上下文会带来显著的计算和显存压力；FlashAttention 通过分块和减少中间结果读写来降低显存流量，但并没有把标准全注意力的数学关系改成线性复杂度。

## 4. MHA：Multi-Head Attention

多头注意力不是把一个注意力结果重复多次，而是把隐藏维度拆成多个头，让不同头在不同投影空间中计算关系。

假设隐藏维度 `d_model=4096`、Query 头数 `h=32`，每头维度常取 `d_head=128`。但 Query 头数和 KV 头数不一定相同：MHA 通常每个 Query 头有对应的 K/V 头；GQA/MQA 会让多个 Query 头共享 K/V 头，以压缩 KV Cache。

## 5. RoPE：旋转位置编码

Attention 本身只根据向量内容计算相似度，不知道 token 在序列中的绝对位置或先后关系，因此需要位置机制。RoPE（Rotary Position Embedding）将 Query 和 Key 的成对维度按位置角度旋转，使点积中自然包含相对位置信息。

二维示意：

\[
\begin{bmatrix}x'_1\\x'_2\end{bmatrix}=
\begin{bmatrix}\cos\theta & -\sin\theta\\\sin\theta & \cos\theta\end{bmatrix}
\begin{bmatrix}x_1\\x_2\end{bmatrix}
\]

不同维度对使用不同频率；位置越变，旋转角度越变。实现上一般对 Q/K 应用旋转，而不是对 V 做同样变换。RoPE 不等于“自动拥有无限上下文”：把训练长度外推到很长序列时，仍可能需要 RoPE scaling 等方法，并且要实测质量和稳定性。

## 6. FFN：对每个 token 做非线性变换

Attention 负责 token 之间的信息交换，FFN（Feed-Forward Network）主要负责在每个 token 的特征维度上进行非线性变换。在标准两层 FFN 中：

\[
\mathrm{FFN}(x)=W_2\,\sigma(W_1x+b_1)+b_2
\]

通常中间维度大于模型隐藏维度。对一个序列而言，FFN 会对每个位置独立地执行相同的一组参数；位置之间的信息主要在 Attention 等模块中交换。

## 7. GeGLU：门控 FFN 的一种形式

GeGLU 属于 Gated Linear Unit 家族。它用一路特征做内容变换，另一路经 GELU 激活后作为门控，两路逐元素相乘：

\[
\mathrm{GeGLU}(x)=\left(\mathrm{GELU}(xW_g)\odot(xW_v)\right)W_o
\]

- `W_g`：生成门控信号的投影。
- `W_v`：生成候选内容的投影。
- `⊙`：逐元素乘法。

门控机制可以让网络按输入动态调节特征通道。SwiGLU 使用 SiLU/Swish 作为门控激活，在一些现代 LLM 中较常见。GeGLU 和 SwiGLU 都是 GLU 变体，不应混为一个名称。

## 8. RMSNorm：归一化激活幅度

RMSNorm 根据向量的均方根缩放激活，不像标准 LayerNorm 那样先减去均值再缩放。简化公式：

\[
\mathrm{RMSNorm}(x)=\frac{x}{\sqrt{\frac{1}{d}\sum_{i=1}^{d}x_i^2+\epsilon}}\odot g
\]

其中 `g` 是可学习的缩放向量，`ε` 用来避免分母过小。RMSNorm 计算相对简单，已被不少 LLM 采用；但不能仅凭某个归一化模块判断模型整体一定更快或更好，真实效果取决于完整实现、数值精度和硬件。

## 9. 将模块放到一起看

典型 Pre-Norm block 可以近似写成：

\[
h'=h+\mathrm{Attention}(\mathrm{Norm}(h))
\]
\[
h_{next}=h'+\mathrm{FFN}(\mathrm{Norm}(h'))
\]

残差连接为信息和梯度提供直接路径；归一化控制激活尺度；Attention 混合上下文；FFN 对特征做非线性变换。堆叠多个 Block 后，表示逐层更新。

## 10. 常见误区

| 误区                     | 更准确的说法                   |
| ---------------------- | ------------------------ |
| Attention 就是模型全部能力     | FFN、残差、归一化、数据和训练目标同样重要。  |
| Attention 权重能完全解释模型推理  | 它能展示部分信息交互，但不是可靠的完整解释。   |
| RoPE 让上下文长度无限增加        | 长度外推会受训练分布、数值和配置限制。      |
| 头越多效果越好                | 头数、头维度、KV 头数和训练规模需要协同选择。 |
| GeGLU、SwiGLU 是同一算法     | 它们属于相关的门控 FFN 变体，激活函数不同。 |
| RMSNorm 一定优于 LayerNorm | 是设计取舍，需在特定训练与推理栈中验证。     |

## 11. 动手检查清单

- [ ] 能写出 Q/K/V 的形状，并解释 `T`、`d_model`、`num_heads`、`head_dim`。
- [ ] 能说明为什么 decoder 需要 causal mask。
- [ ] 能解释 Attention 和 FFN 各自的职责。
- [ ] 能用自己的话说明 RoPE 为什么作用在 Q/K 上。
- [ ] 能辨别 GeGLU、SwiGLU 与普通两层 FFN。
- [ ] 能写出 RMSNorm 的核心公式，并解释它与 LayerNorm 的区别。

## 参考资料

1. Vaswani et al., [Attention Is All You Need](https://arxiv.org/abs/1706.03762), 2017。
2. Su et al., [RoFormer: Enhanced Transformer with Rotary Position Embedding](https://arxiv.org/abs/2104.09864), 2021。
3. Touvron et al., [LLaMA: Open and Efficient Foundation Language Models](https://arxiv.org/abs/2302.13971), 2023。
4. Dao et al., [FlashAttention-2](https://arxiv.org/abs/2307.08691), 2023。
