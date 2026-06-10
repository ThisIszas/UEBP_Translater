---
name: bp-node-to-cpp
description: 把 BlueprintExporter 导出的蓝图节点文本(*_exported.txt)翻译并实现为 UE C++ 方法。当用户要求"把某个蓝图节点/导出文件的某方法在 .h/.cpp 里实现一遍""翻译蓝图逻辑成 C++""参考蓝图导出实现 xxx"时使用。
---

# 蓝图节点导出 → C++ 实现

把 UE `BlueprintExporter` 插件导出的纯文本节点图（`*_exported.txt`），翻译成**可编译、可读、忠实于原图执行流**的 UE C++ 实现，落到指定的 `.h`/`.cpp` 里。

不是生成"给人看的伪代码"——目标是能进项目编译的真实实现，所以必须用当前代码库里**真实存在的 API**，而不是照搬蓝图里的辅助节点名。

## 触发场景

- "把某个导出文件里的 `someMethod` 在某个 `.h`/`.cpp` 里实现一遍"
- "方法名改为 `someMethodV2`" —— 用户常要求改名以与原蓝图调用并存
- "参考蓝图节点导出，翻译/实现某逻辑成 C++"

## 前置参考（按需读，不要全量读）

参考文件已随技能放在**同级目录**，是自包含的，不依赖任何外部仓库或特定项目：

- 导出**格式规范**：[`export-format-spec.md`](export-format-spec.md)（节点标题/短ID/Pin 方向/Execution Flow 的含义）。下面"格式速查"已浓缩常用部分，通常不必再打开。
- 翻译器项目说明：[`translator-overview.md`](translator-overview.md)（理解工具定位即可）。

## 工作流程

### 1. 读输入与目标
- 读导出文件中**目标方法对应的那个 Graph**（`--- Graph: <方法名> (Function) ---` 到下一个 `---` 之间）。导出文件可能很大，用 Grep 定位 Graph 起止行再按区间 Read，不要盲目全量读。
- 读目标 `.h`/`.cpp` 现状，确认类名、已有 include、命名风格。
- 若项目根或模块下有 `CLAUDE.md`/约定文档，先读它，遵循该项目的代码风格与编译约定。
- 注意用户要求的**新方法名**（如 `xxxV2`）。

### 2. 解析该 Graph 的执行流（关键）
- **以引脚连接为准，不是 Execution Flow 摘要**。导出格式的设计原则：代码生成只依赖引脚连接，执行流摘要可能有重名歧义。
- 每个节点块：`←` 是输入引脚（数据来自 `-> 源节点.源引脚`），`→` 是输出引脚（`exec` 的 `then` 决定下一步执行）。
- 从 `[FUNC_ENTRY]` 的 `then` 出发，沿 exec 链走一遍，把每个 impure 调用、分支(`BRANCH`)、循环(`Macro: ForLoop`/`ForEachLoop`)、`SWITCH`、`Cast`、`SPAWN_ACTOR`、`Op:`(中缀运算) 还原成对应控制流。
- `Macro: ForLoop` 的 `Last Index` 常接 `Op: -`（`length - 1`），还原为 `for (i = 0; i <= length-1; ++i)`。`ForEachLoop` 还原为 range-for。
- `DoOnce` 宏 → 用一个 `bool bXxxHandled` 守卫，循环内只执行一次。
- `Knot`/reroute 在导出里下游可能被丢弃，按数据连线推断真实目标。

### 3. 对齐真实 API（不可跳过）
蓝图节点名 ≠ C++ 函数名。必须在**当前代码库**里查到真实签名后再写：
- 蓝图静态函数库节点（形如 `SomeHelpers::DoThing`）→ 用 Glob/Grep 找到对应的 C++ 类与方法，核对真实签名（参数顺序、类型、返回值、是否成员方法）。
- 引擎常用节点 → 对应到引擎真实接口，例如 `GetDisplayName` → `UKismetSystemLibrary::GetDisplayName`，`GetAllActorsOfClass/WithTag`、`SpawnActor`、`PrintString` 等用对应的 `UGameplayStatics`/`AActor`/`UKismetSystemLibrary` 接口。先确认头文件与签名，再调用。
- 蓝图里引用的其它**蓝图类**（形如 `BP_Xxx`）→ 在代码库里找对应的 C++ port 类（命名前缀/约定随项目而定），优先调用其已迁移好的 `V2`/等价方法。用 Glob/Grep 确认存在再调用，找不到就向用户确认。
- 用到的插件类型，先定位其 Public 头文件确认 include 路径（优先用插件提供的伞头），再使用。
- 如果某个蓝图成员变量在目标 C++ port 类上还不存在、但翻译逻辑需要它，补一个对应的 `UPROPERTY` 到那个类上（加注释说明它对应蓝图的哪个变量）。

### 4. 写实现
- 遵循当前项目的代码风格约定（见模块/项目的 `CLAUDE.md`）：文件头版权注释、UE 前缀规范（`A`/`U`/`F`/`E`）、注释语言与"说明为什么而非复述代码"、暴露蓝图用 `UFUNCTION(BlueprintCallable/BlueprintPure)` 等。无约定文档时沿用目标文件现有风格。
- 在方法实现顶部写一段注释，概述这是复刻哪个蓝图事件、分几步、每步对应蓝图什么逻辑。
- **蓝图里只在单函数内使用的"成员变量"（临时容器/中间值）还原为函数局部变量，不要做成类 `UPROPERTY` 成员。** 蓝图常把临时数据提升为成员变量，那是可视化脚本的局限，不应带进 C++。仅当确有跨方法共享需求才提升为成员，且提升前与用户确认。
- 蓝图里的子函数/辅助函数一并实现为类方法。
- 头文件加上新方法声明、必要的 `UPROPERTY`（如生成 Actor 用的 `TSubclassOf`）、前向声明与 include。

### 5. 收尾告知
- 如果改动/新增了 `USTRUCT/UENUM/UCLASS/UPROPERTY/UFUNCTION`，提醒用户：**需重新生成工程并编译一次**，让 UHT 生成 `*.generated.h`。
- 说明哪些蓝图临时变量被还原为了局部变量、新增了哪些属性、`TSubclassOf` 一类引用需要在蓝图/默认值里指定具体类。
- 主动提出可否帮忙编译验证。

## 导出格式速查

- 节点标题：`[语义名] (短ID)`，如 `[SomeHelpers::GetInteger] (CallFunc_3)`。
- Pin：`←` 输入 / `→` 输出；`(exec)` 是执行引脚；`= 值` 是字面默认值；`-> 节点.引脚` 是连线。
- 常见节点标记：`BRANCH`(if/else)、`SWITCH`/`SWITCH(String)`、`Macro: ForLoop`/`ForEachLoop`/`DoOnce`、`Cast: X`、`SPAWN_ACTOR`、`Op: +/-/==/>=`(中缀)、`FUNC_ENTRY`/`FUNC_RESULT`、`MAKE_STRUCT`。
- `Op: -` 接在 ForLoop 的 `Last Index` 上几乎总是 `length - 1`。
- 基础类型(bool/int/float/string)的 Pin 不带类型注解，是导出格式的精简，不代表无类型。

## 注意
- 翻译以"忠实执行流 + 可编译"为先；拿不准的语义（如某分支阈值、某运算符）回到引脚连线逐一核对，必要时参考同模块已有的 `V2`/等价实现，看它如何逐节点核对运算符与边界。
- 不要在最终代码或对用户的说明里以裸节点 ID（`K2Node_xxx`、`CallFunc_8`）作为主要表述，用功能语义描述，必要时括号附注 ID。
