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

  // 赛道设定
  track: {
    width: 14, // 路面宽度
    samples: 420, // 曲线采样密度（闭合环道）
    checkpointCount: 8, // 检查点数量
    checkpointRadius: 9, // 判定半径
    offTrackMargin: 3, // 超出路面多少米触发回正
    uvRepeat: 18, // 路面 shader 纹理重复次数
  },

  // 本地存档 key（零成本加分项）
  storageKey: 'neon-loop-racer-best',
} as const;

export type GameConfig = typeof GAME_CONFIG;
