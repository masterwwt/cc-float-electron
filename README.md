# 八爪鱼 CC 控制台

Claude Code 桌面伴侣 — 实时监控 CC 终端状态，自动分配八爪鱼悬浮窗，支持 cc-connect 微信消息通知。

## 界面概览

### 终端列表

![终端列表](assets/screenshots/terminal-list.png)

**终端列表**是控制台的默认主页，提供对所有设备上 Claude Code 终端的集中管理：

- **实时状态监控**：每个终端卡片显示当前运行状态（空闲/思考中/执行中/等待输入/出错/压缩中），状态以彩色圆点配合动画指示，一目了然
- **工作目录追踪**：显示每个终端当前所在的工作目录路径，悬停可查看完整路径
- **当前工具标签**：实时展示终端正在调用的工具（Bash/Edit/Write/Read/Grep 等），配以图标标识，方便了解 AI 正在执行的操作
- **任务进度**：显示每个终端的任务完成情况（已完成/总计），进度一目了然
- **最近活动流**：以标签形式展示最近 4 次工具调用记录，快速回顾终端行为
- **八爪鱼开关**：每个终端可独立控制是否显示桌面悬浮窗，一键开启/关闭
- **搜索过滤**：顶部搜索框支持按路径、状态、终端编号、工具名模糊搜索
- **主动扫描**：点击刷新按钮主动扫描设备上的所有终端，3 秒自动轮询

> 顶部菜单栏：文件（退出） / 视图（终端列表、cc-connect、系统配置、关于） / 帮助

### cc-connect 连接

![cc-connect连接](assets/screenshots/cc-connect.png)

**cc-connect** 页面提供微信消息桥接的完整管理界面，让 Claude Code 任务完成通知直达微信：

- **服务状态**：顶部卡片显示 cc-connect 服务的运行状态（运行中/未运行）及版本号
- **一键启动/重启**：点击按钮即可启动或重启 cc-connect 后台服务，无需手动执行命令行
- **微信绑定**：点击「绑定微信」后扫码即可完成绑定，操作流程简单直观
- **活跃会话**：实时列出当前所有活跃的微信会话，显示平台、用户、消息数量和最近活动时间
- **任务通知开关**：独立控制是否在任务完成时通过 cc-connect 发送微信消息通知
- **新手指南**：内置四步引导（启动服务 → 绑定微信 → 发送消息验证 → 开启通知），降低上手门槛
- **自动重连**：5 分钟 keepalive 心跳保持连接活跃，发送失败自动重启重试

---

## 功能特性

- **终端监控**：自动检测设备上所有 Claude Code 终端，显示实时状态（空闲/思考中/执行中/等待输入/出错）
- **八爪鱼悬浮窗**：每个 CC 终端对应一个可拖拽的八爪鱼组件，圆环光效指示当前状态
- **控制台面板**：标准桌面应用窗口，左侧菜单栏，终端列表管理、cc-connect 配置、系统设置
- **cc-connect 集成**：任务完成后自动通过微信发送通知，支持一键启动/绑定微信
- **独立弹出面板**：点击八爪鱼弹出终端详情（当前工具、任务列表、最近活动）
- **自动分配 ID**：CC 终端启动时自动分配编号，无需手动配置
- **主题切换**：支持暗色/亮色/自动三种主题模式
- **全局快捷键**：`Ctrl+Shift+O` 一键呼出/隐藏控制台

---

## 快速开始

### 方式一：安装包（推荐）

直接下载安装程序，双击运行即可完成安装：

| 版本 | 下载链接 | 说明 |
|------|----------|------|
| **安装版** | [CCFloat-Setup-1.0.0.exe](https://github.com/masterwwt/cc-float-electron/releases/latest/download/CCFloat-Setup-1.0.0.exe) | NSIS 安装程序，支持自定义安装路径，自动创建桌面快捷方式和开始菜单项 |
| **便携版** | [CCFloat-Portable-1.0.0.exe](https://github.com/masterwwt/cc-float-electron/releases/latest/download/CCFloat-Portable-1.0.0.exe) | 无需安装，双击直接运行，适合 U 盘携带 |

> **本地构建产物**：`dist/CCFloat-Setup-1.0.0.exe`（安装版），`dist/CCFloat-Portable-1.0.0.exe`（便携版）

安装完成后，还需安装 CC 钩子脚本以启用终端状态同步：

```powershell
cd hooks
powershell -ExecutionPolicy Bypass -File install.ps1
```

### 方式二：源码开发

```bash
# 1. 克隆项目
cd cc-float-electron
npm install

# 2. 安装 CC 钩子
cd hooks
powershell -ExecutionPolicy Bypass -File install.ps1

# 3. 启动开发模式
cd ..
npm start
```

### 打包构建

```bash
# 构建安装版 + 便携版
npm run build

# 仅构建安装版 (NSIS)
npm run build:nsis

# 仅构建便携版
npm run build:portable

# 仅构建目录（不打包，用于调试）
npm run build:dir
```

构建产物输出到 `dist/` 目录。

---

## 使用方式

启动任意 Claude Code 终端后：

- **控制台**自动弹出，显示所有终端状态
- **八爪鱼**自动出现在桌面右下角
- 右键八爪鱼 → 打开控制台 / 隐藏
- 点击八爪鱼 → 弹出终端详情面板
- 拖拽八爪鱼 → 移动位置
- `Ctrl+Shift+O` → 全局快捷键呼出控制台

## 多终端

每个 CC 终端自动分配唯一编号，对应独立的八爪鱼：

```bash
# 终端 1（自动分配 ID=1）
claude

# 终端 2（自动分配 ID=2）
claude
```

也可手动指定：

```bash
CC_FLOAT_ID=3 claude
```

## 状态光环

| 状态 | 颜色 | 动画 |
|------|------|------|
| 空闲 | 蓝色 | 呼吸 |
| 思考中 | 琥珀色 | 呼吸 |
| 执行中 | 绿色 | 快速脉冲 |
| 等待输入 | 紫色 | 呼吸 |
| 出错 | 红色 | 快速脉冲 |
| 压缩中 | 橙色 | 旋转 |

## cc-connect 通知

1. 控制台 → cc-connect → 启动服务
2. 绑定微信（扫码）
3. 开启任务通知
4. 任务完成 → 微信自动收到消息

5 分钟 keepalive 保持连接活跃，发送失败自动重启重试。

## 项目结构

```
cc-float-electron/
├── src/
│   ├── main.js          # Electron 主进程
│   ├── preload.js       # IPC 桥接
│   ├── renderer.js      # 八爪鱼渲染
│   ├── index.html       # 八爪鱼窗口
│   ├── dashboard.html   # 控制台窗口
│   ├── popup.html       # 弹出面板
│   └── styles.css       # 样式
├── hooks/
│   ├── state-writer.py  # CC 钩子脚本
│   ├── install.ps1      # 安装脚本
│   └── settings.template.json
├── assets/
│   ├── icon.ico         # 应用图标
│   └── screenshots/     # 界面截图
├── dist/                # 构建产物
│   ├── CCFloat-Setup-1.0.0.exe
│   └── CCFloat-Portable-1.0.0.exe
├── package.json
└── README.md
```

## 技术栈

- **Electron** — 桌面框架
- **Python** — CC 钩子脚本
- **cc-connect** — 微信消息桥接
- **pm2** — 进程管理


