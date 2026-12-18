# 夏目安安 · AI 桌宠

基于 Electron + WebGL 的桌面宠物，角色为《魔法少女的魔女审判》的 **夏目安安（Natsume An-An）**。
桌宠使用「伪 Live2D」网格形变动画（呼吸 / 摇摆 / 上下浮动 / 头发微动），并通过 DeepSeek API 与你对话，
会根据聊天内容自动切换情绪表情。

## 一、启动

双击运行 **`启动桌宠.bat`** 即可。

> 首次使用若提示缺少 Electron，请先安装依赖（见下文“安装”）。

启动后角色会出现在屏幕 **右下角**，默认平静表情，持续轻微呼吸/摇摆。

## 二、基本操作

| 操作 | 效果 |
| --- | --- |
| 单击角色 | 打开 / 关闭对话气泡 |
| 按住角色拖动 | 移动桌宠位置 |
| 气泡内输入文字 + 回车（或 ➤） | 与安安对话（流式输出） |
| 气泡底部“开心 / 生气 / 难过 / 惊讶 / 害羞”按钮 | 手动切换情绪 |
| 气泡右上角 × | 关闭气泡（若正在生成会同时取消） |
| 托盘图标双击 | 打开对话 |
| 托盘右键菜单 | 对话 / 表情设置 / 设置 / 置顶 / 退出 |

## 三、情绪系统

- 内置 12 种情绪：平静、开心、生气、难过、惊讶、害羞、得意、害怕、疲惫、思考、黑化、慌乱。
- 收到回复后，程序会按关键词自动判断情绪并平滑切换表情（约 0.6s 交叉淡入 + 轻微弹跳）。
- 等待回复时会切到「思考」，出错时会切到「难过」。

### 表情编辑器（重要）

由于 15 张立绘是程序自动编号的，**首次使用建议打开「表情设置」逐一确认每张立绘对应的情绪**：

1. 托盘右键 → **表情设置…**
2. 先在上方点选一个情绪（如“开心”）
3. 在下方网格里点选一张立绘，即可把该情绪绑定到这张图（实时预览）
4. 全部确认后点 **保存**

绑定结果保存在 `settings.json` 的 `emotions` 字段里，随时可改。

## 四、设置

托盘右键 → **设置…**：

- **DeepSeek API Key**：默认已填入，可替换为自己的 key。
- **模型**：默认 `deepseek-chat`（也可填 `deepseek-reasoner`）。
- **API 地址**：默认 `https://api.deepseek.com/chat/completions`。
- **角色大小**：0.5 ~ 2.0 倍。
- **置顶显示**：是否始终置于最前。

## 五、目录结构

```
pet/
├─ main.js                 # Electron 主进程（窗口/托盘/DeepSeek 流式代理）
├─ preload.js              # 安全 IPC 桥
├─ settings.json           # 默认设置种子（仅首次运行复制到 userData，见第八节）
├─ renderer/
│  ├─ index.html / style.css
│  ├─ renderer.js          # WebGL 网格形变动画引擎（伪 Live2D）
│  └─ app.js               # 情绪识别、对话、交互、表情编辑器
├─ assets/
│  ├─ expressions/         # 15 张原始立绘拆分（e01~e15，全尺寸）
│  ├─ web/                 # 用于渲染的 1024px 贴图
│  ├─ icon.png / tray.png  # 图标
│  └─ expressions/source_map.txt  # e01~e15 与原文件哈希的对应表
└─ 立绘/                   # 原始 avif 素材（未改动）
```

## 六、安装（仅当 node_modules 缺失时）

```bat
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
node_modules 缺失时执行：
  set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
  pnpm install
  node node_modules\electron\install.js
```

## 七、人设

安安是 15 岁、白发紫瞳、穿哥特萝莉装的家里蹲少女，自称“吾辈”，说话带夏目漱石《我是猫》式的
文绉绉口吻，性格郁娇、情绪化、别扭。系统提示词（`settings.json` 的 `persona`）已按其设定编写，
可自行调整语气。

## 八、常见坑（务必看）

### 1. 复制/打包后启动只弹 `[ERROR] Electron not found`

原因：`node_modules` 是用 pnpm 装的，`node_modules\electron` 其实是一个指向
`.pnpm\electron@33.4.11\node_modules\electron` 的**目录联接（junction）**。
用剪贴板复制、压缩包解压、网盘同步等方式搬家工程时，junction 会退化成一个**空文件夹**，
于是 `node_modules\electron\dist\electron.exe` 不存在 —— 但 `.pnpm` 里的真身是完好的。

修复（在工程目录执行，不需要管理员权限，也不需要 node/pnpm）：

```bat
rmdir "node_modules\electron"
mklink /J "node_modules\electron" "node_modules\.pnpm\electron@33.4.11\node_modules\electron"
```

`启动桌宠.bat` 已内置自动修复：找不到 `electron.exe` 时会自动重建上面这个联接再启动；
如果 `.pnpm` 里也没有真身（说明 node_modules 真的没装全），才需要按第六节重装。
搬运工程时用 `robocopy /MIR` 或 `xcopy /E /K` 之类的命令，别用资源管理器拖拽。

### 2. 改了 `settings.json` 却没生效

程序运行时**不读**工程目录里的 `settings.json`，而是读写 userData 副本：

```
%APPDATA%\夏目安安\settings.json
```

工程内那份只在**首次运行**（userData 里还没有该文件时）作为种子被复制过去。
所以要改 API Key / 人设 / 表情映射：走托盘 → 「设置…」/「表情设置…」，或直接改上面的
userData 文件；想恢复出厂设置就删掉该文件再启动。

### 3. 对话报 `Authentication Fails, Your api key: ****xxxx is invalid`

这不是程序问题，是 DeepSeek 那把 key 已失效/被吊销（HTTP 401）。换一把有效 key：
托盘 → 「设置…」→ DeepSeek API Key → 保存。程序会自动切回「难过」表情提示出错，
其余功能（立绘、表情、拖动、托盘）不受影响。
