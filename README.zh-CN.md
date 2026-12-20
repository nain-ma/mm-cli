# mm-cli

[English](./README.md)

**专为移动热点 / 低流量场景打造的远程 AI Agent 启动器（`SSH -C` + `tmux` + 交互式下拉菜单 + macOS 剪贴板图片实时同步）。**

适合随身笔记本连手机热点、但家里有 Mac mini / 宽带服务器的开发者：在本机终端优雅地操控远端常驻的 `agy`、`omp`、`codex`、`claude` 会话，重活全走家里宽带。

## 核心特性

- **极致省流量**：模型请求、联网搜索、`git clone`、`npm`/`brew` 安装、编译全部在远端宽带执行；本机只传压缩后的纯文本终端流（`ssh -C`，连续干活 1 小时通常 `< 1~2 MB`）。
- **交互式下拉引导（零依赖）**：直接输入 `mm`，上下键或打字模糊筛选：
  - 一键恢复远端正在运行的 `tmux` 会话；
  - 新建会话时依次选择 **Agent（`agy` / `omp` / `codex` / `claude` / `shell`）→ 远端工作目录（自动扫描常用项目目录 + 记忆最近目录 + 智能匹配本机同名目录）→ 会话名**。
- **断网 / 合盖不丢会话**：会话托管在远端 `tmux` 中，按 `Ctrl+B` 再按 `D` 随时挂后台，或直接关窗断网，下次输 `mm` 原封不动回到对话现场。
- **本机复制图片 → 自动同步到远端剪贴板**：
  - 在连着远端会话时，本机截屏或 `Cmd+C` 复制图片，后台自动检测、使用 macOS 原生 `sips` 智能压缩超大 Retina 截图（省热点流量），复用 SSH ControlMaster 瞬间传到远端 `/tmp/mm-clip/latest.png`，并自动写入远端系统剪贴板；
  - 远端 `tmux` 状态栏会弹出一条不打断画面的提示：`📋 Image synced (142.3KB) -> Cmd/Ctrl+V or @/tmp/mm-clip/latest.png`，直接粘贴或 `@/tmp/mm-clip/latest.png` 即可发给远端 Agent。
- **零外部依赖**：纯 Node.js ESM（`>= 18`），无需安装 `node_modules` 或 `fzf`。

## 环境要求

- **本机**：macOS（图片剪贴板同步依赖 macOS 原生 `osascript` / `sips`；Linux 也可正常使用 SSH + tmux 功能）、Node.js `>= 18`、已配置免密 SSH 登录。
- **远端机器**：macOS 或 Linux，已安装 `tmux`（`brew install tmux` / `apt install tmux`）及你想用的 CLI 工具（`agy` / `omp` / `codex` / `claude`）。

## 安装方式

```bash
git clone https://github.com/nain-ma/mm-cli.git
cd mm-cli
chmod +x ./bin/mm.js
ln -sf "$(pwd)/bin/mm.js" ~/.local/bin/mm
```

或者使用 `npm link` 全局注册 `mm` 命令。

## 快速上手

1. **设置默认远端主机**（会自动读取 `~/.ssh/config` 里的别名）：
   ```bash
   mm host macmini2
   ```
2. **启动交互式下拉菜单**：
   ```bash
   mm
   ```
   * 列表顶部直接显示远端所有活着的任务会话，回车秒进；
   * 选 `+ New session` 可依次选 Agent、选远端目录、起会话名；
   * 任何列表界面直接打字即可实时模糊过滤。

3. **常用快捷命令**：
   ```bash
   mm agy                      # 在最近使用的目录快速启动/恢复 agy 会话
   mm omp ~/Projects/my-app    # 在指定目录启动/恢复 omp 会话
   mm codex -s fix-auth        # 启动/恢复指定名称的 codex 会话
   mm ls                       # 查看远端所有运行中的 tmux 会话
   mm clip                     # 手动把当前本机剪贴板图片推到远端一次
   mm kill                     # 交互式结束某个远端会话
   mm config                   # 查看配置文件路径和当前配置
   mm --no-clip                # 本次会话临时关闭图片剪贴板自动同步
   ```

## 配置文件说明

配置文件默认位于 `~/.config/mm/config.json`（首次使用自动生成），你可以自由增删 `tools` 列表或调整图片压缩上限 `maxWidth`：

```json
{
  "defaultHost": "macmini2",
  "recentDirs": {
    "macmini2": ["~/Projects/my-app", "~"]
  },
  "tools": [
    { "id": "agy", "label": "agy", "command": "agy", "desc": "Google Antigravity CLI" },
    { "id": "omp", "label": "omp", "command": "omp", "desc": "Oh My Pi coding agent" },
    { "id": "codex", "label": "codex", "command": "codex", "desc": "OpenAI Codex CLI" },
    { "id": "claude", "label": "claude", "command": "claude", "desc": "Claude Code CLI" },
    { "id": "shell", "label": "shell", "command": "", "desc": "普通终端 (zsh/bash)" }
  ],
  "clipboard": {
    "enabled": true,
    "pollMs": 800,
    "maxWidth": 1920,
    "remoteDir": "/tmp/mm-clip"
  },
  "ssh": {
    "compress": true,
    "serverAliveInterval": 15,
    "serverAliveCountMax": 3
  }
}
```

## 开源协议

MIT
