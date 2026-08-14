// ======================================================
// character-lib-v1.0 TypeScript 类型定义
// 用于 IDE 自动补全和类型检查
// 用法: 在 tsconfig.json 中 include 此文件, 或直接复制到项目
// ======================================================

/** 角色方向 */
type CharacterFacing = 'front' | 'back' | 'side';

/** 动作类型 */
type CharacterAction = 'idle' | 'walk' | 'blocked';

/** 部件角色（运行时按它决定动画姿态） */
type PartRole =
  | 'torso'       // 身体（上下颠簸）
  | 'armL'        // 左上臂（摆臂）
  | 'armR'        // 右上臂（摆臂）
  | 'forearmL'    // 左前臂（摆臂，需 parent 绑上臂）
  | 'forearmR'    // 右前臂（摆臂，需 parent 绑上臂）
  | 'prop'        // 道具/装饰（不主动摆动）
  | 'head'
  | 'leg'
  | string;       // 扩展用

// ==================== Rig JSON 定义 ====================

/** 单个部件配置 */
interface RigPart {
  /** 图片文件名（如 "SAG1_front_body.png"） */
  file: string;
  /** 相对 ASSET/CHARACTER 的目录路径（如 "SAG/SAG1"） */
  srcDir: string;
  /** 图片原始宽度（px） */
  w: number;
  /** 图片原始高度（px） */
  h: number;
  /** 相对角色原点的 X 偏移（px），原点=脚底骨盆 */
  x: number;
  /** 相对角色原点的 Y 偏移（px） */
  y: number;
  /** 旋转锚点，占图片宽高的比例 0~1（可超出） */
  pivot: [number, number];
  /** 绘制层级（越大越靠前） */
  z: number;
  /** 部件角色 */
  role: PartRole;
  /** 绑定父部件名（子部件跟随父部件旋转） */
  parent?: string;
  /** 水平镜像（右臂复用左臂贴图） */
  flipX?: boolean;
  /** 基础旋转角度（度），运行时在此基础上叠加动画 */
  baseRot?: number;
  /** 部件独立缩放，1=原始尺寸 */
  scale?: number;
  /** 晃动幅度倍率，1=正常，0=静止，0.2=微动 */
  wobbleMul?: number;
}

/** 单个朝向的配置（front / back / side） */
interface RigDirection {
  /** 基础缩放（暂未使用，由 faction 统一控制） */
  baseScale: number;
  /** 绘制顺序（从底到顶） */
  order: string[];
  /** 部件映射 */
  parts: Record<string, RigPart>;
}

/** 完整的 Rig JSON 结构 */
interface RigJSON {
  /** 角色ID */
  role: string;
  /** 派系 */
  faction: string;
  /** 正面配置 */
  front?: RigDirection;
  /** 背面配置 */
  back?: RigDirection;
  /** 侧面配置（可选） */
  side?: RigDirection;
}

// ==================== 运行时 API ====================

/** 角色实例 */
interface Character {
  /** 当前 X 位置（由游戏代码每帧设置） */
  x: number;
  /** 当前 Y 位置（由游戏代码每帧设置） */
  y: number;
  /** 当前朝向 */
  facing: CharacterFacing;
  /** 左右镜像：1=朝右, -1=朝左 */
  faceDir: number;
  /** 整体缩放（默认 1） */
  scale: number;
  /** 动画速度倍率（默认 1） */
  speed: number;
  /** 是否显示调试信息（原点/关节） */
  debug: boolean;

  /** 设置持续动作 */
  setAction(action: CharacterAction): void;
  /** 触发被挡回弹（一次性，自动衰减回 idle） */
  triggerBlocked(): void;
  /** 每帧更新，dt = 时间增量（秒） */
  update(dt: number): void;
  /** 绘制到 canvas */
  draw(ctx: CanvasRenderingContext2D): void;
}

/** CharacterEngine 类（角色加载器） */
interface CharacterEngine {
  /**
   * 加载角色
   * @param baseUrl 图片和 rig.json 所在目录（以 / 结尾）
   * @param rigFile rig.json 文件名
   * @returns 角色实例
   */
  load(baseUrl: string, rigFile: string): Promise<Character>;
}

declare var CharacterEngine: {
  new (): CharacterEngine;
  prototype: CharacterEngine;
};

// ==================== 派系缩放规则 ====================

/**
 * 三派系尺寸规则（交付前已统一）
 * SAG (智慧) = 0.85
 * SCT (游侠) = 0.90
 * MUS (肌肉) = 1.00
 */
declare const FACTION_SCALE: Record<string, number>;
