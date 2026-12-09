/**
 * 全局可调参数：答辩时调手感、调视觉都集中在这里改，
 * 避免参数散落在各个模块里找不到。
 */
import type { MapId } from './maps';

/** AI 难度档位：新手 / 入门 / 职业（玩家在主菜单选择） */
export type AiDifficulty = 'rookie' | 'normal' | 'pro';

/** 每档难度对应一套 AI 参数：速度基准、分级差、弯道减速与走线水平 */
export interface DifficultyPreset {
  label: string;
  desc: string;
  baseSpeed: number; // 直道基准速度 m/s
  skillSpread: number; // 四辆车之间的水平差距（越大差距越明显）
  cornerSkill: number; // 弯道预判能力 0~1：越高越会提前减速、走内线
  cornerPenalty: number; // 弯道减速占基准速度的比例：难度越低减速越多
  lapSpeedUp: number; // 每圈提速 m/s
  reaction: number; // 跟车/超车反应速度倍率
}

export const DIFFICULTIES: Record<AiDifficulty, DifficultyPreset> = {
  rookie: {
    label: '新手',
    desc: 'AI 均速约 86km/h，明显慢，可轻松超越',
    baseSpeed: 24, // 旧值 27：新手档回落到易上手速度
    skillSpread: 0.22,
    cornerSkill: 0.55, // 旧值 0.58
    cornerPenalty: 0.18, // 旧值 0.15，弯道减速占基准速度比例（越大越慢）
    lapSpeedUp: 0.4, // 旧值 0.5
    reaction: 1.0,
  },
  normal: {
    label: '入门',
    desc: 'AI 均速约 148km/h，与玩家平跑贴身缠斗',
    baseSpeed: 41, // 旧值 34
    skillSpread: 0.16,
    cornerSkill: 0.84,
    cornerPenalty: 0.09,
    lapSpeedUp: 0.7,
    reaction: 1.2,
  },
  pro: {
    label: '职业',
    desc: 'AI 直道约 162km/h，需加速带 + 氮气反超',
    baseSpeed: 45, // 旧值 40.5，入弯让速保留反超窗口
    skillSpread: 0.10,
    cornerSkill: 1.00,
    cornerPenalty: 0.05, // 旧值 0.06
    lapSpeedUp: 1.0,
    reaction: 1.50, // 旧值 1.55
  },
};

export const GAME_CONFIG = {
  // 比赛设定
  totalLaps: 3,
  countdownSeconds: 3,

  // 车辆物理（cannon-es 简化刚体模型）
  vehicle: {
    mass: 150,
    // 真实赛车式缓慢提速：0→100km/h 约 4~5 秒，接近极速时加速明显变缓。
    // 推力 = engineForce × (1 - accelDrag × speed/maxSpeed)，线性衰减、高速仍有约四成推力维持极速。
    engineForce: 1450, // 低速最大推力（N），a≈9.7m/s²，克制不暴躁
    brakeForce: 3200, // 刹车/倒车推力（N）
    maxSpeed: 42, // 最高速 m/s（≈151 km/h），硬上限，杜绝 187 数字满屏闪烁
    accelDrag: 0.6, // 高速推力衰减比例：极速时保留 40% 推力与风阻平衡
    steerRate: 2.1, // 转向角速度系数
    gripForce: 1500, // 侧向抓地力：越大越不飘，同时抑制车身高频抖动
    driftGripScale: 0.18, // 手刹时抓地力比例
    rideHeight: 0.6, // 车身重心离地高度
    wheelRadius: 0.38,
    // 氮气：拾取道具后按空格释放，短时突破极速并给明显推背感
    nitroForce: 4200, // 额外推力（N），明显强于普通油门
    nitroSpeedBonus: 18, // 额外限速（m/s），氮气时极速≈216km/h
    nitroDuration: 2.6, // 单次持续秒数
    nitroChargesMax: 3, // 最多囤积次数
    // 加速带：经过瞬间给予的提速（m/s）与推力持续时间
    boostPadSpeed: 10,
    boostPadDuration: 1.6,
    // 路障碰撞：撞上后减速但仍保留足够动能，玩家可以立刻转向/加速脱困
    barrierSlow: 0.62, // 碰撞后车速保留比例（0.62 = 保留 62%，惩罚明显但不至于卡死）
  },

  // 赛道设定（真实赛道轮廓：OKAYAMA CIRCUIT，周长约 2400m）
  track: {
    width: 13, // 路面宽度（略收窄以适配真实赛道的发卡弯，避免自交）
    samples: 900, // 曲线采样密度（2400m 赛道，每约 2.7m 一个采样点）
    checkpointCount: 12, // 检查点数量（覆盖长直道与各弯角）
    checkpointRadius: 14, // 判定半径（采样点更稀，需略放大以保证不漏判）
    offTrackMargin: 3, // 超出路面多少米触发回正
    uvRepeat: 80, // 路面 shader 纹理重复次数（赛道更长）
  },

  // AI 对手（借鉴 LibreCorsa 的分级思路：不同 skill 对应不同速度）
  ai: {
    count: 4, // AI 对手数量
    baseSpeed: 31, // 基准速度 m/s（被难度 preset 覆盖，此处为回退值）
    skillSpread: 0.2, // 等级速度差
    lapSpeedUp: 0.6, // 每圈提速 m/s
    speedJitter: 1.2, // 速度随机波动幅度 m/s
    laneOffset: 3.2, // 相对中心线的车道偏移，避免 AI 重叠
    avoidDistance: 12, // 前车距离小于此值时尝试避让
  },

  // 赛道道具：每圈在分段随机位置掉落多个氮气罐
  pickup: {
    perLap: 3, // 旧值 1：每圈掉落 3 个，分段分布
    radius: 3.2, // 拾取判定半径（m）
    startT: 0.08, // 掉落位置避开起跑线前后这段比例
    endT: 0.92,
  },

  // 本地存档 key（零成本加分项）
  storageKey: 'neon-loop-racer-best',
  difficultyKey: 'neon-loop-racer-difficulty',
  mapKey: 'neon-loop-racer-map',
} as const;

export type GameConfig = typeof GAME_CONFIG;

/** 当前选中的 AI 难度：运行时可变（主菜单/设置切换），不放进 as const 配置里 */
export const runtimeConfig: { difficulty: AiDifficulty; mapId: MapId } = {
  difficulty: 'normal',
  mapId: 'city',
};
