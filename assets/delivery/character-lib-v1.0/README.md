# Character Lib v1.0 — 6 角色 2D 骨骼角色库

6 个可活动角色（3 派系 × 2 角色），使用 **2D 骨骼拼装 + 程序动画**。
**移动轨迹由游戏代码控制**，运行时只负责按 rig.json 拼装与播动作。

---

## 目录结构

```
character-lib-v1.0/
├── ASSET/CHARACTER/     ← 角色资产（PNG + rig.json）
│   ├── MUS/             ← 肌肉派（MUS1, MUS2）
│   │   ├── ARMS/        ← 共享手臂图
│   │   ├── MUS1/        ← MUS1.rig.json + 贴图
│   │   └── MUS2/
│   ├── SAG/             ← 智慧派（SAG1, SAG2）
│   │   ├── SAG_arm/
│   │   ├── SAG1/
│   │   └── SAG2/
│   └── SCT/             ← 游侠派（SCT1, SCT2）
│       ├── SCT_arm/
│       ├── SCT1/
│       └── SCT2/
├── character-runtime.js ← 运行时引擎（单文件，UMD）
├── rig-editor.html      ← 可视化装配器（双击即用）
├── character-preview.html← 自包含预览（双击即用）
├── types.d.ts           ← TypeScript 类型定义
└── README.md
```

---

## 3 分钟接入

```html
<script src="character-runtime.js"></script>
<canvas id="game"></canvas>
```

```js
const ctx = document.getElementById('game').getContext('2d');
const eng = new CharacterEngine();

// 1) 载入角色
const hero = await eng.load('/assets/character/SAG/SAG1/', 'SAG1.rig.json');

// 2) 每帧设置位置 + 朝向
hero.x = pathX;  hero.y = pathY;
hero.facing = showBack ? 'back' : 'front';
hero.faceDir = movingLeft ? -1 : 1;

// 3) 设动作
if (hitWall) hero.triggerBlocked();
else if (moving) hero.setAction('walk');
else hero.setAction('idle');

// 4) 主循环
function loop(dt) {
  hero.update(dt);
  hero.draw(ctx);
  requestAnimationFrame(loop);
}
```

---

## rig.json 字段说明

每个角色对应一个 `*.rig.json`，是**拼装配置的唯一标准**。

| 字段 | 说明 |
|------|------|
| `role` | 角色ID（如 SAG1） |
| `faction` | 派系（SAG / SCT / MUS），决定整体尺寸 |
| `front` / `back` | 正面/背面配置，各有 `order` + `parts` |
| `order` | 绘制顺序，从底到顶，决定遮挡 |
| `parts` | 部件映射 |

**每个部件（part）的字段：**

| 字段 | 必填 | 说明 |
|------|------|------|
| `file` | ✓ | 图片文件名 |
| `srcDir` | ✓ | 相对 ASSET/CHARACTER 的路径 |
| `w`, `h` | ✓ | 图片原始像素尺寸 |
| `x`, `y` | ✓ | 相对角色原点（脚底骨盆）的偏移 |
| `pivot` | ✓ | 旋转锚点，占图片宽高的比例 0~1 |
| `z` | ✓ | 绘制层级 |
| `role` | ✓ | `torso` / `armL` / `armR` / `forearmL` / `forearmR` / `prop` |
| `parent` | - | 父部件名（前臂绑上臂、道具绑手臂） |
| `flipX` | - | 水平镜像（右臂复用左臂贴图） |
| `baseRot` | - | 基础旋转角度 |
| `scale` | - | 部件独立缩放 |
| `wobbleMul` | - | 动画晃动幅度倍率（0=静止） |

---

## 动作语义

- **`walk`** — 四肢按相位反向摆动（`sin`驱动）+ 身体上下颠簸，无需补帧
- **`blocked`** — `triggerBlocked()` 触发 0.4s 衰减回弹，自动回到 idle，可与 walk 叠加
- **`idle`** — 静止站立（默认）

---

## 派系尺寸

运行时请按派系应用整体缩放：

| 派系 | 缩放 | 角色 |
|------|------|------|
| SAG（智慧） | 0.85 | SAG1（学者·书包+书）, SAG2（学者） |
| SCT（游侠） | 0.90 | SCT1（工匠）, SCT2（工匠） |
| MUS（肌肉） | 1.00 | MUS1（音乐家·刷子）, MUS2（音乐家） |

---

## ⚠️ 重要：调整位置的方法

### 方法一：rig-editor.html（推荐）

双击打开 `rig-editor.html` → **① 加载资产文件夹** → 选 `ASSET/CHARACTER` 文件夹 → 从左侧拖拽部件到画布 → 拖拽摆放 → 点部件设 pivot 锚点 → 滚轮或 `[`/`]` 旋转 → 属性面板调数值 → **导出 RIG JSON** 替换原文件。

【适合】发现角色在游戏里错位、肘部断裂、道具位置不对时，用编辑器调整并导出。

### 方法二：JSON 直接编辑

直接修改 `*.rig.json` 数值：
- `x`, `y` — 移动位置
- `pivot` — 改锚点（关节位置）
- `baseRot` — 调基础角度

改完在 `character-preview.html` 里验证。

### 方法三：预览器微调

双击 `character-preview.html`，用右侧面板的滑块实时调整选中部件的位置/锚点/镜像/父子绑定 → 调满意后点 **"保存当前修改"**（localStorage 持久化）→ 最后 **"导出 rig.json"** 下载文件覆盖原文件。

---

## API 参考

```typescript
interface Character {
  x: number;                     // 位置（由游戏代码每帧设）
  y: number;
  facing: 'front' | 'back' | 'side';
  faceDir: 1 | -1;              // 左右镜像
  scale: number;                // 整体缩放（默认1）
  speed: number;                // 动画速度（默认1）
  debug: boolean;               // 显示关节

  setAction(action: 'idle' | 'walk' | 'blocked'): void;
  triggerBlocked(): void;       // 一次性回弹
  update(dt: number): void;     // dt 秒
  draw(ctx: CanvasRenderingContext2D): void;
}

interface CharacterEngine {
  load(baseUrl: string, rigFile: string): Promise<Character>;
}
```

---

## 已知约束

1. 右手臂使用 `flipX` 镜像左臂贴图，如果肘部对齐不对，在 rig-editor 中调整右前臂的 `pivot` 锚点。
2. 道具（书、包、刷子等）需要 `parent` 绑到手臂才会跟随摆动，如不需要请移除 `parent` 字段。
3. 若需要新的动作（挥手、搬运），在 `character-runtime.js` 的 `poseRot()` 函数里加分支即可，无需改 rig。
4. 同派系角色共享手臂图，rig 里 `srcDir` 指到共享目录即可。

---

## 交付摘要

| 文件 | 用途 | 给谁 |
|------|------|------|
| `ASSET/CHARACTER/` | 角色图片 + rig.json | 项目直接引用 |
| `character-runtime.js` | 运行时渲染引擎 | 项目中引用 |
| `rig-editor.html` | **可视化调整工具** | 美术/开发调位置用 |
| `character-preview.html` | 自包含预览+微调 | 快速验证 |
| `types.d.ts` | TypeScript 类型 | 开发 IDE 提示 |
