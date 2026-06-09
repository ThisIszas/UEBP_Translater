# CLAUDE.md

UE BlueprintExporter 导出文本 → JavaScript / TypeScript / C++ 翻译器。
目标是**让人读懂蓝图逻辑**，生成的代码不保证能直接编译运行。

## 文件结构

| 文件 | 角色 |
|------|------|
| `translator.js` | 核心引擎（解析 + 代码生成）。浏览器挂 `window.BPTranslator`，Node 下 `module.exports`，也是 CLI。**唯一需要改的源文件。** |
| `template.html` | 网页 UI 模板，含占位符 `//__TRANSLATOR_CORE__`。 |
| `index.html` | ⭐ 交付物：自包含单文件网页。由 `template.html` 注入 `translator.js` 构建而成，**不要手改**。 |
| `sample/TestExport_exported.txt` | 真实导出样例（翻译器输入），回归测试用。同目录的 `TestExport.T3D` 是 UE 中复制节点得到的原始 T3D（参考用），`result.png` 是网页版运行截图。 |
| `sample/README.md` | BlueprintExporter 插件 & 导出格式参考文档。导出插件来自 https://github.com/ThisIszas/BlueprintExporter |

## 构建

`index.html` 由模板 + 核心拼接生成（改完 `translator.js` 或 `template.html` 后必须重建）：

```bash
node -e 'const fs=require("fs");
fs.writeFileSync("index.html",
  fs.readFileSync("template.html","utf8").replace("//__TRANSLATOR_CORE__",
  fs.readFileSync("translator.js","utf8")),"utf8");'
```

## 测试 / 运行

```bash
node translator.js sample/TestExport_exported.txt js      # 单语言: js | ts | cpp
node translator.js sample/TestExport_exported.txt all     # 三种都输出
```

无自动化测试套件；回归方式是对 `sample/` 样例跑 `js/ts/cpp`，确认不崩溃且逻辑合理。
端到端验证内联核心与模块输出一致：

```bash
node -e 'const fs=require("fs");
const core=/<script>([\s\S]*?)<\/script>/.exec(fs.readFileSync("index.html","utf8"))[1];
const w={}; new Function("window",core)(w);
const s=fs.readFileSync("sample/TestExport_exported.txt","utf8");
console.log(w.BPTranslator.generate(s,"js")===require("./translator.js").generate(s,"js"));'
```

## 输入格式（BlueprintExporter 导出文本）

```
=== Blueprint: NAME (Parent: PARENT) ===
=== Variables ===
  name : Type [= default]                       # 变量名可含空格/中文/括号
--- Graph: NAME [(Function)] ---                 # 无 "(Function)" 即 EventGraph
[NodeTitle] (ShortId)                            # 节点头
  (Override)                                     # 可选：覆写事件标记
  → PinName (type) [= literal] -> Target.Pin[, …]   # 输出引脚（→）
  ← PinName (type) [= literal] [-> Source.Pin]      # 输入引脚（←）
=== Execution Flow ===
  NodeTitle [Label] --> NodeTitle               # 仅用于"结构"视图，代码生成不依赖它
```

关键点：
- **节点头用短 id**（`CallFunc_4`），**连接用全 id**（`K2Node_CallFunction_4.Pin`）。
  `translator.js` 的 `FULL_TO_SHORT` 表负责互转；新节点类型要在这张表加映射。
- 一个引脚可**同时**有 `= 默认值` 和 `-> 连接`（连接优先用于代码生成）。
- 代码生成**只依赖引脚连接**（id 无歧义），不依赖 `Execution Flow`（按标题、有重名歧义）。

## 架构（translator.js）

四段流水线，皆为纯函数：

1. **`parse(text)`** → IR：`{name, parent, variables[], graphs[{name,isFunction,nodes[],byShort{},flow[]}]}`。
   每个 node：`{title, id, kind, pins[], inByName{}, outByName{}, outVars{}}`。
   `kind` = 短 id 去掉尾部 `_数字`（如 `CallFunc`、`VarSet`、`ITE`、`Macro`）。
2. **`generateIR(bp)`** → class 模型 `{name, parent, fields[], methods[]}`。
   `GraphContext` 按图遍历：从入口节点（`FuncEntry` / `CustEvent` / `Event`）沿 exec 引脚走，
   产出**语言无关的语句/表达式 IR**（`{t:'if'|'switch'|'foreach'|'forrange'|'vardecl'|'assign'|'call'…}`）。
   - `emitExec(nodeId, visited, out)` 按 `node.kind` 分派到 `emitBranch/emitSwitch/emitMacro/emitCast/…`。
   - `resolveInput` / `evalOutput` 递归把数据引脚解析成表达式；纯节点（VarGet、Op、GetArrayItem…）内联，impure 调用结果存临时变量（`node.outVars`）。
   - `visited` 防重复，控制流汇合点输出 `// → continues at …` 注释。
3. **`makeEmitter(lang)`** → 把语句/表达式 IR 渲染成字符串。三语言共用一套 IR，差异集中在 `expr/stmt/cppType/tsType` 等少数函数。C++ 用 PascalCase 标识符（`nm()`），JS/TS 用 camelCase。
4. **`generate(text, lang)`** = 串起以上三步。

### 加新节点支持的步骤
1. 若是新 K2Node 类型：在 `FULL_TO_SHORT` 加 `K2Node_Xxx: 'Short'`。
2. 在 `emitExec` 的 `switch(node.kind)` 加 case，或在 `evalOutput`（纯节点）加分支。
3. 复用已有语句 IR（`if/switch/foreach/…`）即可三语言自动支持。

## 已知限制（源于导出格式，非 bug）

- **运算符节点**（插件 v8+）现在**直接导出符号**：节点标题为 `Op: +` / `Op: ==` / `Op: <` / `Op: AND` / `Op: NOT` / `Op: min` …（见 sample README §5.10 `GetOperatorSymbol`）。
  - `emitOp()` 从标题取符号后**直接映射**，不再猜测、不再加 `/*?*/`：算术/比较/位运算（`+ - * / % > >= < <= == != & | ^`）原样作中缀；词形 `AND/OR/XOR → && / || / ^`；`NOT` 作一元 `!`；`NAND/NOR → !(a && b) / !(a || b)`；`min/max` 渲染为 `min(a, b)` 调用。
  - 注：`/*?*/` 标记仍可能出现在**连接无法解析**处（如被导出丢弃的执行 Knot 下游），那是另一回事，与运算符无关。
  - **运算符函数调用**：`KismetMathLibrary` / `KismetStringLibrary` 里那些本质是运算符的函数（`Percent_IntInt`、`Add_IntInt`、`EqualEqual_StrStr`、`Concat_StrStr`、`Not_PreBool` …）以普通 CallFunction 形式导出。`kismetOp()`（在 `buildCall` 开头）按"首个 `_` 前的 token"查 `KISMET_BIN` 表，命中即折叠成中缀/一元表达式（`i % 2`、`a == b`），未命中（如 `Conv_*` 转换函数）保持普通调用。
- **Knot（reroute）节点无头**：导出文本不给 Knot 写节点头，只在连接里出现。
  - 数据 Knot（同时被 `.InputPin`/`.OutputPin` 引用）可通过 `knotSrc` 反查喂入源、透明解析。
  - 执行 Knot（只出现 `.InputPin`）的下游目标被导出丢弃，无法恢复，渲染为 `// (reroute …) 后续执行节点未在导出中记录`。
- **拆分的结构体引脚**（`Loc X`/`Loc Y`/`Loc Z`、`(Roll)/(Pitch)/(Yaw)`）由 `collectInputs`/`componentOf` 合并回 `{x,y,z}` 结构；`Make*` 节点（MakeVector/Transform…）渲染为结构体。
- 重名变量（如蓝图里多个显示名为 `x`/`y`/`z` 的变量）会生成同名字段、相互覆盖——忠实反映源数据。
- 生成代码以可读性为先，**不保证可编译运行**。

## 约定

- ES5 风格 JS（`var`/`function`），无构建工具、无依赖、无 npm。保持单文件可直接 `node` 跑、可直接浏览器打开。
- 改 `translator.js` 后**务必重建 `index.html`** 并对两个样例回归。
