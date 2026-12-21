# 3D 角色层的素材来源

> v3.3.0 起，2V2 的选角画面和对战场地把角色显示为 3D 模型（`public/avatar3d.js`）。
> **这些 3D 模型由人工智能生成**：用腾讯混元 3D 按每名角色的原画生成。游戏画面上也标明了「AI 生成」。

## 3D 角色模型（AI 生成）

- 文件：`models/<角色 id>.glb`，每名角色一个，共 8 个：暖阳学者（`sun`）、玄夜知狐（`fox`）、白龙司书（`dragon`）、幻星灵猫（`star`）、月律奏者（`moon`）、青岚雅士（`fan`）、深海女仆（`tide`）、黑曜公主（`crown`）。角色 id 与 `public/assets/chars/` 里的立绘相同。
- 生成工具：腾讯混元 3D Studio（<https://3d.hunyuan.tencent.com/>）的「图生3D · 多视图」，模型版本 V3.6，2026-12-20 至 2026-12-21 生成。
  - 输入：每名角色两张原画。正面立绘 `assets/chars/<id>-front.webp` 放在「正面」视角，3/4 侧身立绘 `assets/chars/<id>.webp` 放在「右 45°」视角；上传前转成 PNG，没做别的改动。
  - 参数：面数 5 万；生成纹理，2K、webp 格式；开启去光处理，贴图不带烘焙光照，由游戏打光；不开无缝贴图。
- 模型保持原画姿势，没有骨骼；原画里看不到的部分（背面、被遮住的地方）由 AI 推断补全。
- 压缩：用 `art-src/tools/glb_slim.py` 重压贴图、量化顶点，每个从约 9～11 MB 压到 1.5～2 MB，外形和 UV 不变。文件里的 `asset.extras.AIGC` 写明是 AI 生成。
- 服务协议：《腾讯混元3D服务协议》（<https://rule.tencent.com/rule/202501080004>）。
  - 第 5.3 条：用服务生成的内容，权利归使用者或依法享有知识产权的权利人。
  - 第 3.3 条：对外发布或传播时，应以显著方式标明由人工智能生成。
  - 第 3.6 条：不得删除平台添加的标识。下载的原始文件里没有元数据标识，贴图也没有可见水印。
- 授权：模型是 2V2 角色形象的再创作，作者和授权范围跟原角色卡一起待主办方确认，见 README「立绘出处与授权」。

## 动作（程序计算，不是 AI 生成）

- 模型没有骨骼，动作由 `public/avatar3d.js` 在浏览器里实时计算：顶点着色器以腰部为支点，让上半身前屈、后仰、扭转和侧弯，头发和裙摆随移动拖曳。
- 斩击光弧、冲刺残影、潜行转暗、受击闪红、宕机变灰都是着色器效果；位移（前冲、后退、起落）沿用全息舞台原有的动作曲线。
- 没有用动作捕捉或外部动画素材。

## 代码库（MIT 许可，全文在 `vendor/three/LICENSE`）

- three.js r180（npm `three@0.180.0`，经 jsDelivr 下载）：`vendor/three/`。
  - 只带用到的文件：核心库、`GLTFLoader`（加载模型）、它依赖的 `BufferGeometryUtils`、`RoomEnvironment`（环境光照）。
  - 页面用 importmap 从本站加载，不连外部 CDN。

## 文件校验（SHA-256 前 16 位）

| 文件（相对 public/） | 字节 | SHA-256 |
| --- | ---: | --- |
| `assets/3d/models/sun.glb` | 1,829,224 | `a4df90f689a9d085…` |
| `assets/3d/models/fox.glb` | 1,977,584 | `cc48a0e6bd9a331d…` |
| `assets/3d/models/dragon.glb` | 1,568,084 | `2509cfce65df8eb0…` |
| `assets/3d/models/star.glb` | 1,910,292 | `fbf61c202c964d1e…` |
| `assets/3d/models/moon.glb` | 1,768,004 | `af2997ea96f6d0c0…` |
| `assets/3d/models/fan.glb` | 1,842,228 | `bb328222a0b07958…` |
| `assets/3d/models/tide.glb` | 1,725,872 | `6f1a9ddd3bf47a88…` |
| `assets/3d/models/crown.glb` | 1,745,524 | `98267c8e103be3a2…` |
| `vendor/three/build/three.module.min.js` | 338,908 | `e2b5ee6bccd38fd6…` |
| `vendor/three/build/three.core.min.js` | 381,124 | `61ba0df005b05991…` |
| `vendor/three/examples/jsm/loaders/GLTFLoader.js` | 114,739 | `67ac5551fdafa6e3…` |
| `vendor/three/examples/jsm/utils/BufferGeometryUtils.js` | 35,539 | `fda7e946b8e0b5ab…` |
| `vendor/three/examples/jsm/environments/RoomEnvironment.js` | 4,899 | `c20f0b4677f6128a…` |
| `vendor/three/LICENSE` | 1,081 | `bfe119ea4fd413f5…` |
