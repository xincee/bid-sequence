<img src="assets/logo.png" alt="标卷 Logo" width="140">

# 标卷 · TenderBinder

**面向投标专员和标书编制团队的 Windows 桌面工作台。**

把招标文件、企业资质、人员证书、业绩和常用模板归到项目里。从导入招标文件、提取关键要求，到填充标书模板和交付前检查，常用操作集中在一个工作台。

## 能做什么

- **建项目、读招标文件**：导入标讯表，按项目归档招标文件和澄清答疑。支持 PDF、Word、TXT，以及江西新点 `.JXZF` 和 `.JXCF` 文件。
- **维护常用资料**：集中管理企业资料、人员证书、项目业绩和模板，跟踪证件到期和月度更新。
- **辅助编制标书**：从招标文件提取项目字段，用已确认的信息填充 Word 和 Excel 模板，复用常用资格材料。
- **交付前检查**：核对报价、检查文件是否齐全，并提示需要人工复核的废标风险。

项目和资料默认存储在本机。可选的 AI 解析默认关闭，启用后，使用该功能时会把待解析文本发往配置的接口。

## 下载 Windows 便携版

从 [v1.7.7 Release](https://github.com/xincee/tender-binder/releases/tag/v1.7.7) 下载 `bid-workbench-v1.7.7-full.zip`，完整解压后双击 `招投标制作工作台.exe`。该文件名沿用原版发布包。

```text
SHA-256  682616737bdda6132c4f64170dae51b5f6c7068b608e69c700c7d66dfc557ac4
```

## 从源码运行

需要 Windows 和 Node.js 22.12 或更高版本。

```powershell
git clone https://github.com/xincee/tender-binder.git
cd tender-binder
npm ci
npm start
```

## 开源许可证

项目源码采用 [MIT 许可证](LICENSE)。第三方依赖沿用各自的许可证。
