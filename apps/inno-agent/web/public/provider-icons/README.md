# Provider and model icon assets

All brand marks come from the [LobeHub Icons](https://lobehub.com/zh/icons)
set (`@lobehub/icons` 6.21.0, MIT), read from the npm package on 2026-11-30.
The package ships icons as React components; each file here is the same
`viewBox` and path data written out as a standalone SVG, with the `<title>`
removed and nothing else changed.

The one exception is the MiMo mark: it is the Xiaomi MiMo logo redrawn as a
standalone SVG from the official artwork (a dark rounded tile with the white
"Mi / Mo" glyphs). Its geometry was measured from that artwork and fitted
until a 51px render matched it pixel by pixel, so the four glyphs keep their
own slightly different sizes on purpose.

Which mark is shown: the provider's own mark when the provider has one,
otherwise the mark of the model line the model id belongs to, otherwise a
robot. So a Doubao model and a DeepSeek model served by Volcengine both show
Volcengine, while a Claude model on a custom endpoint shows Claude.

A provider preset is a platform, and a platform takes its own brand even when
it also stands for a model line: BigModel shares the Z.ai mark with the GLM
models, Tencent TokenHub shows Tencent Cloud (its Hunyuan models have the
Hunyuan mark of their own), and Qianfan shows Baidu AI Cloud while ERNIE
models use the Wenxin mark.

## Provider marks

| File | Provider | LobeHub icon | Variant |
| --- | --- | --- | --- |
| `deepseek.svg` | DeepSeek | `DeepSeek` | Color |
| `kimi.svg` / `kimi-dark.svg` | Kimi | `Kimi` | Color |
| `minimax.svg` | MiniMax | `Minimax` | Color |
| `volcengine.svg` | 火山引擎 | `Volcengine` | Color |
| `xiaomimimo.svg` / `xiaomimimo-dark.svg` | 小米 MiMo | Xiaomi MiMo logo, redrawn | Tile |
| `bailian.svg` | 阿里百炼 | `Bailian` | Color |
| `zhipu.svg` / `zhipu-dark.svg` | 智谱 BigModel (shares the GLM mark) | `ZAI` | Mono |
| `stepfun.svg` / `stepfun-dark.svg` | 阶跃星辰 | `Stepfun` | Mono |
| `tencentcloud.svg` | 腾讯云 TokenHub | `TencentCloud` | Color |
| `baiducloud.svg` | 百度千帆 | `BaiduCloud` | Color |
| `sensenova.svg` | 商汤日日新 | `SenseNova` | Color |
| `ling.svg` | 蚂蚁百灵 | `Ling` | Color |
| `longcat.svg` / `longcat-dark.svg` | 美团 LongCat | `LongCat` | Color + Mono |
| `iaie.svg` | litellm.innospark.cn | iAIE mark (without "Shanghai"), redrawn | Tile |

## Model marks

| File | Models | LobeHub icon | Variant |
| --- | --- | --- | --- |
| `claude.svg` | Claude | `Claude` | Color |
| `openai.svg` / `openai-dark.svg` | GPT, o-series, ChatGPT | `OpenAI` | Mono |
| `gemini.svg` | Gemini, Gemma | `Gemini` | Color |
| `grok.svg` / `grok-dark.svg` | Grok | `Grok` | Mono |
| `zhipu.svg` / `zhipu-dark.svg` | GLM, ChatGLM | `ZAI` | Mono |
| `qwen.svg` | Qwen | `Qwen` | Color |
| `doubao.svg` | Doubao | `Doubao` | Color |
| `hunyuan.svg` | Hunyuan (`hunyuan-*`, `hy3`, `hy4`) | `Hunyuan` | Color |
| `wenxin.svg` | ERNIE | `Wenxin` | Color |
| `innospark.svg` | InnoSpark | InnoSpark flame mark (without wordmark), redrawn | Color |
| `deepseek.svg`, `kimi*.svg`, `minimax.svg`, `xiaomimimo*.svg`, `zhipu*.svg`, `stepfun*.svg`, `sensenova.svg`, `ling.svg`, `longcat*.svg` | the same lines as above | same files | |

- **Dark-theme twins**: LobeHub draws Mono marks, and the main shape of the
  Kimi mark, in `currentColor`. As standalone images that color has to be
  fixed, so those marks exist twice: `#1f1f1f` for the light theme and
  `#ececec` for the dark theme, matching `--inno-text`. The stylesheet shows
  the one matching the active theme; brand colors such as Kimi's blue dot
  stay the same in both files. The LongCat mark is green with details drawn
  in `currentColor`, so it has a twin for the same reason.
- **Gradients**: the Wenxin mark keeps LobeHub's gradient; its id is renamed
  to `wenxin-g` so two icons on one page never share an id.
- **MiMo in the dark theme**: the tile is inverted instead. The light file is
  the logo as designed (`#151c13` tile, `#fffaf5` glyphs); the dark file
  swaps the two colors so a light tile sits on the dark surface. Both files
  share the same geometry.
- **Sizing**: every file is a single-line SVG between 232 B and 2.7 KB.
- **Lookup**: `src/react/settings/vendor-icons.ts` maps providers and model
  ids to these files.

The custom provider intentionally has no brand asset.
