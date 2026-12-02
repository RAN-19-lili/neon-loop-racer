/**
 * 全局可调参数：答辩时调手感、调视觉都集中在这里改，
 * 避免参数散落在各个模块里找不到。
 */
export const GAME_CONFIG = {
  // 比赛设定
  totalLaps: 3,
  countdownSeconds: 3,

  // 车辆物理（cannon-es 简化刚体模型）
  vehicle: {
    mass: 150,
    engineForce: 2100, // 油门推力（N）
    brakeForce: 2600, // 刹车/倒车推力（N）
    maxSpeed: 34, // 最高速 m/s
    steerRate: 1.9, // 转向角速度系数
    gripForce: 900, // 侧向抓地力（越大越不飘）
    driftGripScale: 0.18, // 手刹时抓地力比例
    rideHeight: 0.6, // 车身重心离地高度
    wheelRadius: 0.38,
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
    baseSpeed: 30, // 基准速度 m/s（玩家最高 34，逼近玩家极速让超车有挑战）
    skillSpread: 0.1, // 等级速度差：最慢对手也有基准的 90%，避免末位太好超
    lapSpeedUp: 0.8, // 每圈提速 m/s，随圈数增加难度
    speedJitter: 1.2, // 速度随机波动幅度 m/s
    laneOffset: 3.2, // 相对中心线的车道偏移，避免 AI 重叠
    avoidDistance: 9, // 前车距离小于此值时尝试避让
  },

  // 本地存档 key（零成本加分项）
  storageKey: 'neon-loop-racer-best',
} as const;

export type GameConfig = typeof GAME_CONFIG;
