/**
 * 全局可调参数：答辩时调手感、调视觉都集中在这里改，
 * 避免参数散落在各个模块里找不到。
 */

/** AI 难度档位：新手 / 入门 / 职业（玩家在主菜单选择） */
export type AiDifficulty = 'rookie' | 'normal' | 'pro';

/** 每档难度对应一套 AI 参数：速度基准、分级差、弯道减速与走线水平 */
export interface DifficultyPreset {
  label: string;
  desc: string;
  baseSpeed: number; // 直道基准速度 m/s
  skillSpread: number; // 四辆车之间的水平差距（越大差距越明显）
  cornerSkill: number; // 弯道预判能力 0~1：越高越会提前减速、走内线
  lapSpeedUp: number; // 每圈提速 m/s
  reaction: number; // 跟车/超车反应速度倍率
}

export const DIFFICULTIES: Record<AiDifficulty, DifficultyPreset> = {
  rookie: {
    label: '新手',
    desc: 'AI 速度较慢、入弯保守，适合熟悉赛道',
    baseSpeed: 21,
    skillSpread: 0.26,
    cornerSkill: 0.45,
    lapSpeedUp: 0.3,
    reaction: 0.8,
  },
  normal: {
    label: '入门',
    desc: 'AI 速度适中、会正常减速过弯',
    baseSpeed: 27,
    skillSpread: 0.20,
    cornerSkill: 0.72,
    lapSpeedUp: 0.6,
    reaction: 1,
  },
  pro: {
    label: '职业',
    desc: 'AI 高速攻弯、主动封线超车，挑战极限',
    baseSpeed: 33,
    skillSpread: 0.14,
    cornerSkill: 0.95,
    lapSpeedUp: 0.9,
    reaction: 1.35,
  },
};

export const GAME_CONFIG = {
  // 比赛设定
  totalLaps: 3,
  countdownSeconds: 3,

  // 车辆物理（cannon-es 简化刚体模型）
  vehicle: {
    mass: 150,
    engineForce: 3400, // 油门推力（N），提高以突破旧 122km/h 的无力感
    brakeForce: 2600, // 刹车/倒车推力（N）
    maxSpeed: 52, // 最高速 m/s（≈187 km/h），用户反馈 122 卡住是被旧限速锁死
    steerRate: 2.1, // 转向角速度系数
    gripForce: 1500, // 侧向抓地力：越大越不飘，同时抑制车身高频抖动
    driftGripScale: 0.18, // 手刹时抓地力比例
    rideHeight: 0.6, // 车身重心离地高度
    wheelRadius: 0.38,
    // 氮气：拾取道具后按空格释放，短时提升推力与限速
    nitroForce: 2800, // 额外推力（N）
    nitroSpeedBonus: 16, // 额外限速（m/s）
    nitroDuration: 2.2, // 单次持续秒数
    nitroChargesMax: 3, // 最多囤积次数
    // 加速带：经过瞬间给予的提速（m/s）与推力持续时间
    boostPadSpeed: 12,
    boostPadDuration: 1.8,
    // 路障碰撞：撞上后反弹的横向/纵向冲量（m/s）
    barrierBounce: 9,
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
    baseSpeed: 27, // 基准速度 m/s（被难度 preset 覆盖，此处为回退值）
    skillSpread: 0.2, // 等级速度差
    lapSpeedUp: 0.6, // 每圈提速 m/s
    speedJitter: 1.2, // 速度随机波动幅度 m/s
    laneOffset: 3.2, // 相对中心线的车道偏移，避免 AI 重叠
    avoidDistance: 12, // 前车距离小于此值时尝试避让
  },

  // 赛道道具：每圈在随机位置掉落一次氮气罐
  pickup: {
    perLap: 1, // 每圈掉落数量
    radius: 3.2, // 拾取判定半径（m）
    startT: 0.08, // 掉落位置避开起跑线前后这段比例
    endT: 0.92,
  },

  // 本地存档 key（零成本加分项）
  storageKey: 'neon-loop-racer-best',
  difficultyKey: 'neon-loop-racer-difficulty',
} as const;

export type GameConfig = typeof GAME_CONFIG;

/** 当前选中的 AI 难度：运行时可变（主菜单/设置切换），不放进 as const 配置里 */
export const runtimeConfig: { difficulty: AiDifficulty } = { difficulty: 'normal' };
