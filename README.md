# 蓝图节点 → 代码翻译器 (UEBP Translater)

把 Unreal Engine 蓝图导出的纯文本节点图,翻译成 **JavaScript / TypeScript / C++** 可读代码。

> 目标是**让人读懂蓝图逻辑**(给 AI 或同事看),生成的代码以可读性为先,**不保证能直接编译运行**。

<img src="sample/result.png" width="600">
---

## 它解决什么问题

蓝图(Blueprint)是可视化的节点连线,难以 diff、难以检索、难以让 AI 理解。本工具把蓝图节点图转成结构化代码:

- 事件图(EventGraph)→ 类的方法
- 函数 / 宏 → 方法,变量 → 字段
- 分支 / Switch / 循环 / 类型转换 → 对应的控制流语句
- 数学/字符串运算节点 → 中缀表达式(`a + b`、`i % 2`、`x == y`)

代码生成**只依赖引脚连接**,不依赖可能有重名歧义的执行流摘要,因此结果稳定可靠。

---

## 数据来源

输入文本由 UE 编辑器插件 **BlueprintExporter** 导出:

👉 https://github.com/ThisIszas/BlueprintExporter

该插件在 Content Browser / 蓝图编辑器右键即可把蓝图逻辑导出为 AI 可读的紧凑文本(支持单个导出、全量缓存、保存时自动导出等)。导出格式的完整规范见 [`sample/README.md`](sample/README.md)。

---

## 快速开始

### 网页版(推荐)

直接用浏览器打开 [`index.html`](index.html) —— 单文件、零依赖、可离线使用。

1. 把 BlueprintExporter 导出的 `.txt` 粘贴/拖入左侧文本框(或点「打开 .txt 文件」「载入示例结构」)
2. 右侧切换 **JavaScript / TypeScript / C++ / 结构** 标签查看翻译结果
3. 「复制」或「下载」结果

### 命令行

```bash
node translator.js <export.txt> [js|ts|cpp|all]
```

例如,翻译仓库自带的样例:

```bash
node translator.js sample/TestExport_exported.txt js     # 单语言
node translator.js sample/TestExport_exported.txt all    # 三语言全部输出
```

---

## 示例

`sample/` 目录下提供了一组完整样例:

| 文件 | 说明 |
|------|------|
| `sample/TestExport.T3D` | 在 UE 中复制蓝图节点得到的原始 T3D(参考用) |
| `sample/TestExport_exported.txt` | BlueprintExporter 导出的文本(翻译器的**输入**) |
| `sample/result.png` | 网页版运行截图 |
| `sample/README.md` | BlueprintExporter 插件 & 导出格式参考文档 |

`TestExport` 蓝图里有两个 int 变量 `num1`/`num2`,`BeginPlay` 时调用自定义函数 `calcResult`(返回 `num1 + num2`)并把结果打印到屏幕。翻译为 JS 后:

```js
// Generated from Blueprint: TestExport (Parent: Actor)
class TestExport extends Actor {
    constructor() {
        super();
        this.num1 = 0;
        this.num2 = 0;
    }

    receiveBeginPlay() {  // override
        const calcResult = this.calcResult(this.num1, this.num2);
        KismetSystemLibrary.PrintText(KismetTextLibrary.Conv_IntToText(calcResult, true, 1, 324), true, true, { r: 0, g: 0.66, b: 1, a: 1 }, 2);
    }

    calcResult(num1, num2) {
        return (num1 + num2);
    }
}
```

---

## 文件结构

| 文件 | 角色 |
|------|------|
| `translator.js` | 核心引擎(解析 + 代码生成)。浏览器挂 `window.BPTranslator`,Node 下 `module.exports`,同时也是 CLI。**唯一需要改的源文件。** |
| `template.html` | 网页 UI 模板,含占位符 `//__TRANSLATOR_CORE__`。 |
| `index.html` | ⭐ 交付物:自包含单文件网页。由 `template.html` 注入 `translator.js` 构建而成,**不要手改**。 |
| `sample/` | 真实导出样例 + 截图 + 插件文档,回归测试用。 |
| `CLAUDE.md` | 面向开发者/AI 的架构与扩展说明。 |

---

## 构建

改完 `translator.js` 或 `template.html` 后,需重建 `index.html`(把核心注入模板占位符):

```bash
node -e 'const fs=require("fs");
fs.writeFileSync("index.html",
  fs.readFileSync("template.html","utf8").replace("//__TRANSLATOR_CORE__",
  fs.readFileSync("translator.js","utf8")),"utf8");'
```

---

## 工作原理(四段纯函数流水线)

1. **`parse(text)`** → 中间表示(IR):蓝图名、父类、变量、各图表的节点与引脚连接。
2. **`generateIR(bp)`** → 语言无关的类模型(字段 + 方法 + 语句/表达式 IR)。沿 exec 引脚遍历,纯节点内联、impure 调用存临时变量。
3. **`makeEmitter(lang)`** → 把同一套 IR 渲染成 JS / TS / C++ 字符串(差异集中在少数函数)。
4. **`generate(text, lang)`** = 串起以上三步。

扩展新节点类型的步骤见 [`CLAUDE.md`](CLAUDE.md)。

---

## 已知限制(源于导出格式,非 bug)

- 生成代码以可读性为先,**不保证可编译运行**。
- 执行 Knot(reroute)节点的下游在导出时被丢弃,渲染为注释说明。
- 重名变量会生成同名字段,忠实反映源数据。

更多细节见 [`CLAUDE.md`](CLAUDE.md) 与 [`sample/README.md`](sample/README.md)。

---

## AI 兜底：翻译不理想时

`translator.js` 覆盖了常见控制流和运算符节点,但蓝图节点种类极多,新类型或复杂宏可能翻译结果不理想(注释标记 `/*?*/`、执行流断裂等)。此时可以让 AI 直接读懂导出文本并生成**可编译**的 C++ 实现:

👉 **使用 [`skills/bp-node-to-cpp`](skills/bp-node-to-cpp/SKILL.md)** —— 一份给 Claude Code 等 AI 工具的技能文件:

- 从 BlueprintExporter 导出的 `.txt` 中提取目标 Graph
- 沿引脚连线还原执行流(分支/循环/Switch/Cast/Spawn 等)
- 在代码库里查找真实的 UE C++ API 签名后再落代码
- 输出落到项目 `.h`/`.cpp` 中,可编译、风格一致

**使用方式(以 Claude Code 为例):**

```
/skill:bp-node-to-cpp  把 sample/TestExport_exported.txt 的 beginPlay 在 MyActor.cpp 里实现一遍
```

> 与 `translator.js`「给人读」的定位不同,`bp-node-to-cpp` 以「可编译」为目标,适合需要把蓝图逻辑真正迁移到 C++ 项目的场景。两者互补:先用网页版快速浏览逻辑,再用 AI 技能落地到工程。

---

## 约定

ES5 风格 JS、无构建工具、无依赖、无 npm —— 保持单文件可直接 `node` 跑、可直接浏览器打开。

---

## 贡献(欢迎用 AI 工具)

本项目本身就是为「让 AI 读懂蓝图」而生,因此**强烈推荐用 [Claude Code](https://claude.com/claude-code) 等 AI 编程工具来参与开发**。仓库里的 [`CLAUDE.md`](CLAUDE.md) 已经写好了完整的架构说明、构建命令、回归测试方法和「加新节点支持的步骤」—— AI 工具读完即可直接上手:

- 把核心引擎逻辑、流水线分段、`FULL_TO_SHORT` 映射表等关键约定喂给 AI,改动会更贴合现有风格。
- 改完 `translator.js` 记得让 AI 一并**重建 `index.html`** 并对 `sample/` 样例跑回归(详见 `CLAUDE.md`)。
- 不限于 Claude:Cursor、Copilot、Codex 等同样适用,`CLAUDE.md` 对所有 AI 助手都是有效的上下文。

### 把 Claude 标记为贡献者

GitHub 会识别 commit message 末尾的 **`Co-Authored-By:` trailer** 并把对应身份算作该提交的共同作者(co-author),头像会显示在提交和 PR 上。让 AI 协作的提交带上这一行即可:

```text
你的提交说明

Co-Authored-By: Claude <noreply@anthropic.com>
```

要点:

- `Co-Authored-By:` 必须在 commit message **正文最后**,且**前面空一行**。
- 邮箱要和该贡献者的 GitHub 账号匹配才会关联到头像;Claude 用官方的 `noreply@anthropic.com`。
- 可以叠加多个 `Co-Authored-By:` 行(多个协作者 / 多个 AI 工具)。
- Claude Code 默认就会在它生成的提交里自动追加这一行,无需手动添加。

> 也欢迎直接提 Issue / PR 反馈导出格式新增的节点类型、翻译不合理的地方,或贴上你的蓝图导出样例。

---

## 许可证

本项目基于 [MIT License](LICENSE) 开源。

> 注:输入文本所依赖的 UE 导出插件 [BlueprintExporter](https://github.com/ThisIszas/BlueprintExporter) 为独立项目,其许可证以该仓库为准。
