/**
 * 四张 QQ 飞车风格地图的布局与主题。
 * 布局控制点源自参考工程 qq-speed/src/layouts.js，只取 [x, z]；第三维高度被忽略，
 * 所有赛道一律视为 y=0 平面，以保留现有车辆/AI 的平面物理契约。
 * width 统一为 14 米，适配现有 AI 车道偏移与道具宽度常量。
 */

export type MapId = 'city' | 'aegean' | 'egypt' | 'snow' | 'cyber';
export type RoadStyle = 'asphalt' | 'flagstone' | 'sandstone' | 'plate' | 'cyber';
export type GroundType = 'grass' | 'sand' | 'aegean' | 'snow' | 'plaza' | 'cyber';

export interface MapTheme {
  id: MapId;
  name: string;
  en: string;
  desc: string;
  width: number;
  roadStyle: RoadStyle;
  groundType: GroundType;
  curbA: number;
  curbB: number;
  roadColor: number;
  accent: number;
  skyTop: number;
  skyBottom: number;
  fog: number;
  fogDensity: number;
  boostT: number[];
  bgm: number;
}

export interface MapLayout {
  width: number;
  points: ReadonlyArray<readonly [number, number]>;
}

const TRACK_WIDTH = 14;

/** 闭合赛道中心线控制点（XZ 平面） */
export const LAYOUTS: Record<MapId, MapLayout> = {
  city: {
    width: TRACK_WIDTH,
    points: [
      [-300, -150], [-140, -152], [20, -150], [120, -140],
      [185, -95], [205, -40], [205, 0], [205, 45],
      [215, 110], [270, 170], [360, 190], [410, 250],
      [385, 330], [300, 350], [230, 310], [150, 290],
      [70, 330], [-20, 330], [-90, 290], [-170, 290],
      [-240, 240], [-265, 160], [-262, 70], [-262, 0],
      [-262, -60], [-300, -95], [-370, -110], [-400, -160],
      [-370, -190],
    ],
  },
  aegean: {
    width: TRACK_WIDTH,
    points: [
      [-250, -170], [-60, -178], [110, -168], [215, -130],
      [262, -60], [255, 5], [200, 32], [110, 20],
      [20, 12], [-50, 40], [-55, 95], [10, 118],
      [120, 115], [230, 125], [300, 180], [290, 265],
      [200, 310], [80, 318], [-60, 300], [-180, 250],
      [-275, 170], [-330, 70], [-345, -30], [-325, -120],
    ],
  },
  egypt: {
    width: TRACK_WIDTH,
    points: [
      [0, -330], [0, -200], [4, -80], [0, -10],
      [0, 22], [2, 58], [20, 140], [-30, 215],
      [-130, 235], [-215, 290], [-190, 375], [-70, 400],
      [70, 380], [190, 330], [285, 250], [300, 150],
      [255, 80], [300, 5], [345, -70], [320, -170],
      [240, -250], [160, -320], [120, -410], [40, -450],
      [-20, -420],
    ],
  },
  snow: {
    width: TRACK_WIDTH,
    points: [
      // 单一闭合环线：旧版内圈从 [80,70]/[0,0] 回到起点，与外圈在 [60,60] 附近
      // 几乎贴合、视觉上交叉重叠。改成绕行雪原的连续回环，保留北侧发卡弯但不自交。
      [-200, -200], [-40, -205], [110, -195], [220, -150],
      [265, -70], [255, 15], [210, 100], [170, 180],
      [100, 255], [10, 285], [-75, 260], [-115, 190],
      [-70, 135], [-130, 75], [-200, 30], [-260, -30],
      [-330, -75], [-350, -150], [-300, -200],
    ],
  },
  cyber: {
    width: TRACK_WIDTH,
    // 雨夜霓虹环路：长直道 + 两处发卡弯，整圈闭合且不自交；
    // 非相邻路段最小间距约 32m，避免进度投影/计圈与路外建筑互相干扰。
    points: [
      [-320, -260], [-160, -270], [0, -275], [170, -260], [300, -220],
      [350, -130], [310, -40], [230, 20], [180, 90], [110, 140],
      [20, 165], [-100, 185], [-220, 155], [-300, 75], [-330, -30],
      [-300, -110], [-330, -190],
    ],
  },
};

/** 主题颜色/文案提炼自 qq-speed/src/maps.js */
export const MAPS: Record<MapId, MapTheme> = {
  city: {
    id: 'city',
    name: '十一城',
    en: 'CITY 11',
    desc: '摩天楼群与蓝色霓虹加速带串起都市弯道，沿途塔桥剪影相伴。',
    width: TRACK_WIDTH,
    roadStyle: 'asphalt',
    groundType: 'grass',
    curbA: 0xe53935,
    curbB: 0xffffff,
    roadColor: 0x474b55,
    accent: 0x27c7ff,
    skyTop: 0x2f7fe0,
    skyBottom: 0x8fb8d8,
    fog: 0xcfe6fb,
    fogDensity: 0.00075,
    // 参考工程 city 的四个加速带中，最后两个位于同一处的左右车道；
    // 这里只有归一化 t，因此合并为三个不重叠的位置。
    boostT: [0.0767, 0.2522, 0.8389],
    bgm: 0,
  },
  aegean: {
    id: 'aegean',
    name: '情迷爱琴海',
    en: 'AEGEAN SEA',
    desc: '白墙蓝顶的海岛小镇与石板路面，连续发卡弯考验漂移节奏。',
    width: TRACK_WIDTH,
    roadStyle: 'flagstone',
    groundType: 'aegean',
    curbA: 0x2f7fd8,
    curbB: 0xffffff,
    roadColor: 0x9d9587,
    accent: 0xffd23a,
    skyTop: 0x3a8ee6,
    skyBottom: 0x9cc6e6,
    fog: 0xdcefff,
    fogDensity: 0.00071,
    boostT: [0.0767, 0.4744],
    bgm: 1,
  },
  egypt: {
    id: 'egypt',
    name: '法老金字塔',
    en: 'PHARAOH',
    desc: '金字塔、方尖碑与狮身像守护沙漠赛道，紫白路缘和加速带贯穿全程。',
    width: TRACK_WIDTH,
    roadStyle: 'sandstone',
    groundType: 'sand',
    curbA: 0x5b3f9e,
    curbB: 0xf3e3b5,
    roadColor: 0xc9a36a,
    accent: 0xff9a1f,
    skyTop: 0x3b86d8,
    skyBottom: 0xe9c99a,
    fog: 0xf3dfbd,
    fogDensity: 0.00069,
    boostT: [0.1111, 0.6789],
    bgm: 2,
  },
  snow: {
    id: 'snow',
    name: '雪地大冒险',
    en: 'SNOW ADVENTURE',
    desc: '雪松林、木屋与热气球装点雪原回环，连续发卡弯考验漂移节奏。',
    width: TRACK_WIDTH,
    roadStyle: 'plate',
    groundType: 'snow',
    curbA: 0xc62828,
    curbB: 0xffffff,
    roadColor: 0x3c4a66,
    accent: 0x39c5ff,
    skyTop: 0x3f86d6,
    skyBottom: 0xc9ddf2,
    fog: 0xe3eefb,
    fogDensity: 0.00078,
    boostT: [0.0656, 0.3733],
    bgm: 3,
  },
  cyber: {
    id: 'cyber',
    name: '霓虹夜城',
    en: 'NEON NIGHT CITY',
    desc: '雨夜霓虹街道、城寨楼群与企业塔楼夹道，湿滑路面映出万千灯牌。',
    width: TRACK_WIDTH,
    roadStyle: 'cyber',
    groundType: 'cyber',
    curbA: 0x00e5ff,
    curbB: 0xff2a6d,
    roadColor: 0x141824,
    accent: 0xff2a6d,
    skyTop: 0x03040f,
    skyBottom: 0x2a0b33,
    fog: 0x120a22,
    fogDensity: 0.0012,
    boostT: [0.09, 0.36, 0.64, 0.87],
    bgm: 4,
  },
};

export const MAP_ORDER: MapId[] = ['city', 'aegean', 'egypt', 'snow', 'cyber'];

export function getMap(id: MapId): MapTheme {
  return MAPS[id] ?? MAPS.city;
}
