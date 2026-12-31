# semanticZoom

**目标** 做一个偏轻量的文本查看器，目标是在本地算力上运行。读者用 Shift 加滚轮在长文摘要和细节间切换时，始终找得到刚才读到的位置。模型失效时仍可读原文、查看错误并重试。

这里是实际公开项目根目录 `/home/z/semanticZoom-public`，对应 GitHub 仓库 `https://github.com/ZisIsNotZis/semanticZoom`。相近路径 `/home/z/semanticZoom` 目前只有 `.vite` 缓存，没有源码仓库。父仓 `_local/semanticZoom-position` 是以同一公开基线为对象的旧滚动位置修复实验，不是第二个项目副本。其补丁与浏览器实测范围见该目录 README。当前兼容候选及较新私有证据在父仓 `_local/zoom-anchor`，不与公开树混写。

## 交付边界

公开版见 README.md、docs/DESIGN.md、docs/ACCEPTANCE.md。原产品用 Qwen3.5-0.8B Q4_K_M 与 llama.cpp，保留真实 CPU 和 UI 验收要求。当前远端 default 兼容候选单独验证。遵守上层授权。WSL 中浏览器长期许可仅限明确无头模式，启动前移除 DISPLAY 和 WAYLAND_DISPLAY，绝不启动有头模式；本轮文档核查不启动浏览器。本地模型复验仍须按项目资源和运行授权执行，发布仍受现有发布边界限制。仅以合成文本调用远端，凭据本地注入。不要重开模型、推理引擎或编辑协议横向研究。

逐级切换，原文不可损坏，过期请求不可覆盖当前阅读意图。严格验证 TSV、行对应和长度，最多两次尝试。保护标题、否定、数字、归属和非正文。短文饱和与失败分开，保留最近有效层。失败须可定位到原段、查看原因和原始输出、重试，控制台可查。

## 本机复验边界

本机包补齐固定模型获取与 CPU 启动脚本，修正普通阅读入口，267 个 dist 文件与已测 v12 预览逐字节一致。local-contract/README.md 核对回环调用。cache-contract/cache-check.test.ts 用合成模型及内存缓存替身验证真实 Store，0% 预取两级只调用可见块两次，重开缓存命中无新增调用，100% 两块各 44 层后停止。该测试不证明持久化耐久性。

本地推理尚未获准，浏览器无头模式已获长期许可。需要重新做浏览器复验时，只能在 WSL 使用明确无头模式，启动前移除 DISPLAY 和 WAYLAND_DISPLAY，绝不回退有头模式。用最终包复核首次缩写、回到原文、重开缓存与视口等待。无需重复远端兼容测试。

## 恢复与结论

公开基线 d2f0a63。远端兼容候选 v12 未合并或发布。私有 VIBE 工作区以 _local/zoom-anchor 为证据根，读 history.md 与 boundary/README.md。对公开基线干净副本用 patch -p1 应用 boundary/delta/complete-candidate-v12-full.patch。按锁文件准备依赖，运行 pnpm exec vitest run tests/unit --exclude '**/boundary-five.test.ts' --maxWorkers=1、pnpm exec tsc --noEmit、pnpm build。独立复验 61 项离线回归和类型检查通过。便携入口 delivery/semanticZoom-v12-local.zip，核对同名 .sha256 后解压，运行 node scripts/serve-dist.mjs 5173，按包内中文指引用样文体验。私有证据不列入公开包。

- 公开 v1.0.0 重新下载并验证摘要。public-ui/result.json 记录两次独立开页均能读取 45 块并复制指定标题。未验证原版模型。
- 早期提示示例和样本场景重叠，弃作验收依据。headed/README.md 记录 v9 改用不相关示例和编号原文后的边界。短首行保持原位，三轮带标题目标 b2 均到第一层，两轮到第二层。留出出现对象类别和材质限定损失。
- v9 在短文中删掉“仅”，v10 整块拒绝导致大量不可缩放。v12 修正句尾数量词误判，仅在严格对齐时保留受限句，其他内容继续按原阈值验证。boundary/runs 五个高密度短块均抵达第一层、四个抵达第二层。未达层保留最近有效内容。条件词规则不能保证所有限定、因果和专名。
- boundary/browser/browser-result-v12.json 来自解压后的真实 Chromium 与远端 default。合成长文滚到中间，压缩后目标段纵向偏移 0 像素。成功检验回原、扩写、复制、诊断、重开。三个正文块中两个到第二层，一处编辑不匹配，保留原文。v11 的错位回退记录单独保存在 browser-result-v11.json。重开需要重新选择文件。不可把可用回退等同压缩成功。

限制和停止条件。该兼容预览可体验，尚不宜替换已发布版。进一步优先解决短文有效压缩覆盖与语义限定保留，使用当前反例和独立留出，不放宽校验，不把饱和算成达层。继承原版验收标准，真实目标文档可读、可逆、误差可解释、必要体验和交付路径合格后收口。


## 外部对照

- [Readwise Reader](https://docs.readwise.io/reader) 支持文章、PDF、EPUB 等阅读、标注与 AI 摘要。[Ghostreader](https://readwise.io/ai-policy) 可解释、总结并围绕文档提问。它在资料汇集、跨文档管理和 AI 阅读功能上更完整。semanticZoom 聚焦即时切换摘要与原文并保留阅读位置，离线可用性和原文安全回退是不同的切入点。现有证据只覆盖指定合成文本、有限段落和本地/远端候选，不证明相对 Reader 更快、更准或更原创。
- 下一次比较要固定相同长文、阅读目标和设备视口，记录摘要与原文切换用时、读者回到原位置的误差、事实/限定词遗漏、离线行为与失败恢复；保留逐项原文证据，并把模型质量与阅读界面体验分开报告。