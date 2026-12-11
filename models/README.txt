models/ —— 小模型目录

把改写器模型放在这里（.gguf）：
  默认：qwen3-merged-aigc_zhv3-Q4_K_M.gguf（1,107,408,576 B / 1.1 GB）
  来源：https://huggingface.co/skskk/aigc-rewriter
  镜像：https://hf-mirror.com/skskk/aigc-rewriter
  SHA256：24aff5a1cabe063800348fc1a8c0ef4cedfac338d1aa84fd7eaef1eb4d8c1734

说明：
- 发布包不带模型（1.1 GB 超仓库限制），需自行下载后放进本目录。
- 设置页（DSH 设置 → 肥鱼社交礼仪）会自动读取本目录。
- 文件名需与 config 的 service.modelFile 一致（默认 qwen3-merged-aigc_zhv3-Q4_K_M.gguf）。
- 只认 .gguf；缺文件时设置页会列出本目录现有的 .gguf。
