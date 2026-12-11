launcher/ —— 小模型服务启动器目录

把 llama.cpp 预编译包里的这些文件一起放进本目录：
  llama-server.exe
  同包内的 *.dll（ggml-*.dll、ggml-base.dll 等，缺了会启动失败）

下载：https://github.com/ggml-org/llama.cpp/releases
  选 bin-win-vulkan-x64 或 bin-win-cpu-x64 预编译包，解压后把里面
  llama-server.exe 与全部 dll 复制到本目录。

说明：
- 本目录另有「启动改写器-压缩版.cmd + launch-rewriter.ps1」作为无界面备用；
  日常使用设置页（DSH 设置 → 肥鱼社交礼仪）启动/停止服务即可。
- 设置页也会直接启动本目录的 llama-server。
- 发布包不含这些二进制，需自行下载。
- 不改系统设置、不自动下载、不写注册表、不设开机自启。
