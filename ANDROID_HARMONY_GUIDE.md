# 量化决策终端 v5.4 — 安卓 & 鸿蒙系统转换与 GitHub Actions 指南

## 1. 架构说明（为什么这样设计最稳）
原程序依赖 `pandas` / `numpy` / `akshare`（含 `py_mini_racer` C++ V8 引擎）/ `curl_cffi`（libcurl-impersonate C 库），这些原生 C/C++ 扩展无法在手机端直接免痛编译，且国内手机直连 Yahoo/FRED 与 A股数据容易产生代理冲突。

本转换方案采用 **Capacitor 6 原生 WebView 外壳（零 GMS 依赖） + GitHub Actions 双 Workflow**：
1. **`build-android-harmony.yml`（一键云端打包 APK）**：
   - 自动将你的 `quant_engine.py` 计算结果压缩成 `dashboard.json.gz`（约 **2.4 MB**）内置进 APK，手机安装后**秒开、完全离线可用**；
   - 注入移动端适配层（刘海/挖孔安全区、暗黑无闪屏启动、竖屏自适应排布、4张 Canvas 图表单指拖拽/双指缩放、横竖屏/折叠屏旋转重绘、安卓/鸿蒙返回键拦截）；
   - 自动修补 Android 工程（`minSdk=24` / `targetSdk=34`、递增 `versionCode` 便于覆盖升级、**零 Google Play 服务依赖**），生成通用 `.apk`；
   - **兼容范围**：Android 7 ~ 15、**HarmonyOS 2 / 3 / 4 原生直接安装**；**HarmonyOS NEXT（纯血鸿蒙 5.0+）** 可通过卓易通安装 APK，或直接打开下方自动部署的 PWA 网址“添加到桌面”全屏原生运行。
2. **`sync-market-data.yml`（云端免代理自动更新数据）**：
   - 每个交易日 A 股收盘后（北京时间 16:15）与美股/大宗收盘后（北京时间次日 06:30）自动在 GitHub Ubuntu 服务器运行 `data_updater.py` + `quant_engine.py`（海外直连 Yahoo/FRED，国内直连 AKShare/腾讯，无需手机挂梯子）；
   - 自动附带 `[skip ci]` 提交数据，不会浪费 APK 重复构建时长；同时输出 `.json.gz` 与兼容老旧 WebView 的 `.json` 发布至 `gh-pages`；
   - 手机 App 内点击「🔄 更新国内」或「🌐 更新国外」时，自动从 GitHub Pages + jsDelivr 国内加速镜像拉取最新数据包（约 2.4 MB，1~2 秒完成同步并缓存到本地 IndexedDB）。
3. **局域网直连电脑模式（可选，已内置 CORS 支持）**：
   - 如果想在手机上实时触发家里电脑的 `app.py` 爬虫，在电脑运行 `python app.py --host 0.0.0.0`，然后在手机 App 右上角点 **「📱 数据源」** 填入电脑局域网 IP（如 `http://192.168.1.100:8765`）即可。

---

## 2. 5 分钟上手步骤

### 第一步：上传到 GitHub 仓库
将解压后的整个文件夹推送到你自己的 GitHub 仓库（若希望手机免代理自动同步，建议公开仓库并开启 GitHub Pages）：
```bash
git init
git add .
git commit -m "feat: add Android/HarmonyOS Capacitor app and GitHub Actions workflows"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<你的仓库名>.git
git push -u origin main
```

### 第二步：开启 GitHub Actions 写入权限与 Pages
1. 打开仓库 **Settings → Actions → General → Workflow permissions**，勾选 **Read and write permissions** 并保存。
2. 先手动运行一次 **`Sync Market Data & Deploy PWA`** 生成 `gh-pages` 分支，再打开 **Settings → Pages → Build and deployment**，将 Source 选为 **Deploy from a branch** → `gh-pages` / `/ (root)`。

### 第三步：触发云端打包并下载 APK
1. 进入仓库 **Actions** 页面，点击左侧 **`Build Android & HarmonyOS APK`** → 点击右侧 **Run workflow**（可勾选是否先更新最新行情数据）。
2. 等待构建完成后，在页面底部的 **Artifacts** 区域下载 `QuantTerminal-v5.4-Android-HarmonyOS-APK`，解压即可得到 `.apk` 文件。
3. 如需自动生成带版本号的 Release 下载页，直接推送 tag 即可：
   ```bash
   git tag v5.4.0
   git push origin v5.4.0
   ```

---

## 3. 华为鸿蒙手机安装注意事项
- **HarmonyOS 2 / 3 / 4**：将 `.apk` 传到手机直接点击安装；若弹出“纯净模式 / 外部来源应用”提示，选择“继续安装 / 了解风险并安装”即可。
- **HarmonyOS NEXT（鸿蒙 5.0+）**：
  - **方式 A（推荐，零折腾）**：用华为浏览器打开 `https://<你的用户名>.github.io/<你的仓库名>/`，点击菜单「添加到桌面」，即可以全屏独立 App 形态运行并支持离线缓存。
  - **方式 B**：通过鸿蒙应用市场的「卓易通」容器安装上述 `.apk`。

---

## 4. 可选：配置正式版 Release 签名
如希望打包正式签名版 APK，在本地生成一次 keystore 后，将其 Base64 编码及密码填入 GitHub 仓库 **Settings → Secrets and variables → Actions**：
- `ANDROID_KEYSTORE_BASE64`：`base64 -w 0 release.keystore` 的输出
- `ANDROID_KEYSTORE_PASSWORD`：keystore 密码
- `ANDROID_KEY_ALIAS`：密钥别名
- `ANDROID_KEY_PASSWORD`：密钥密码
