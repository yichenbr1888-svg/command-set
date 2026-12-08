# 指令集（Command Set）

AI 驱动的代码指令查询器 Obsidian 插件。

## 功能

- **解释指令**：输入一条代码指令（MySQL、Linux、Docker、Git 等），AI 解释其含义与关键参数。
- **生成指令**：输入中文需求描述，AI 给出对应的代码指令。
- 点击搜索面板外侧的按钮，在「解释」（放大镜）和「生成」（闪光）间切换。在输入框中也可按 Tab 切换，按 Enter 查询。Shift+Tab 返回上一控件，Esc 将焦点移到搜索按钮。
- 支持流式和非流式输出，可取消查询。结果下方显示请求方式、首段正文和总耗时。每次查询都是独立的单轮请求，不携带上下文。
- 完整回答会随查询保存在本地历史，点击记录即可查看。「重新查询」会发起新的请求。「清空」会删除全部历史记录及回答。
- 支持复制完整回答或单个代码块。

## 安装

从 GitHub Releases 下载同一版本的 `main.js`、`manifest.json` 和 `styles.css`，放进库的 `.obsidian/plugins/command-set/` 目录。重新加载 Obsidian 后，在「设置 → 第三方插件」中启用「指令集」。

## 联网和数据

解释和生成指令时，插件会把当前输入、提示词、所选模型以及你填写的额外请求参数发送到设置中的 OpenAI 兼容接口。测试连接时，插件会向同一个接口发送测试消息。配置了 API Key 时，请求会用它进行身份验证。第三方服务如何处理请求和是否收费，取决于你选择的服务商。

插件设置（包括 API Key）以及查询历史和回答保存在当前库的插件数据文件中。请勿分享该数据文件，也不要在查询中输入密码、令牌或其他敏感信息。

## 设置

在 设置 → 指令集 中配置：

- **API 地址**：OpenAI 兼容接口 Base URL（如 `https://api.openai.com/v1`、`https://dashscope.aliyuncs.com/compatible-mode/v1`）。
- **API Key**：接口密钥。
- **模型**：模型名称（如 `gpt-4o-mini`、`deepseek-chat`、`qwen-flash`）。
- **最大输出 token**：限制回答长度，填 0 时使用接口默认值。
- **额外请求体（JSON）**：例如 `{"enable_thinking": false}` 或 `{"stream": false}`，不能覆盖模型与消息。
- **测试连接**：使用当前配置发送简短的测试消息，显示连接结果和响应时间。

## 打开方式

- 左侧功能区终端图标，或命令面板「指令集：打开查询主页」。

## 开发

```bash
pnpm install
pnpm dev    # watch
pnpm build  # 生产构建
pnpm lint
```

构建产物 `main.js`、`manifest.json`、`styles.css` 复制到 vault 的 `.obsidian/plugins/command-set/` 后启用。
