import * as THREE from 'three';
import skyVertex from '../shaders/sky.vert.glsl?raw';
import skyFragment from '../shaders/sky.frag.glsl?raw';
import type { MapTheme } from '../config/maps';

/**
 * 大气时段预设：当前默认 day，结构先留好，不引入复杂昼夜循环。
 * dawn/dusk 只作为配色与太阳角度数据，后续切换时 Sky/Scene 同步取同一项即可。
 */
export const TIME_PRESETS = {
  day: {
    zenith: 0x1f5fa5, horizon: 0x9ec8e6, ground: 0x8fa9b6,
    sun: 0xfff4d6, sunDir: [70, 110, 40] as const,
    fog: 0xa6c4d0, background: 0xa6c2d8,
    hemiSky: 0xd6ecff, hemiGround: 0x7e9485,
  },
  dawn: {
    zenith: 0x3b6bb0, horizon: 0xf2c9a8, ground: 0xb0a496,
    sun: 0xffd0a0, sunDir: [-90, 38, 25] as const,
    fog: 0xd3b6a4, background: 0xd9bda8,
    hemiSky: 0xf0d6c8, hemiGround: 0x8d7d72,
  },
  dusk: {
    zenith: 0x244b86, horizon: 0xe49a72, ground: 0x8d7d78,
    sun: 0xffb07a, sunDir: [95, 30, -30] as const,
    fog: 0xba8f80, background: 0xc39684,
    hemiSky: 0xe4b8a0, hemiGround: 0x746b68,
  },
} as const;

export type TimePresetName = keyof typeof TIME_PRESETS;

/**
 * 大气天空穹顶：一个以相机为中心的巨大球体（BackSide 渲染），
 * 片元着色器做瑞利/米氏散射近似、fbm 程序化白云与地平线辉光（白天模式）。
 * 这是本项目的核心图形学考点之一（与车漆、点阵地台、赛道 shader 并列）。
 *
 * 设计要点：
 *   - 球体每帧跟随相机位置，相机永远在球内，不会出现"走出天空"的穿帮；
 *   - depthWrite=false + renderOrder=-1，保证天空永远画在最底层、不遮挡场景；
 *   - 颜色在 ACES 色调映射前给出，靠渲染器统一色调映射。
 */
export class Sky {
  readonly mesh: THREE.Mesh;
  private readonly uniforms: {
    uTime: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uZenith: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uSunColor: { value: THREE.Color };
    uGround: { value: THREE.Color };
  };

  constructor() {
    const preset = TIME_PRESETS.day;
    this.uniforms = {
      uTime: { value: 0 },
      // 与 Scene 主光方向共用同一预设，归一化后指向太阳
      uSunDir: { value: new THREE.Vector3(...preset.sunDir).normalize() },
      uZenith: { value: new THREE.Color(preset.zenith) },
      uHorizon: { value: new THREE.Color(preset.horizon) },
      uSunColor: { value: new THREE.Color(preset.sun) },
      uGround: { value: new THREE.Color(preset.ground) },
    };

    const material = new THREE.ShaderMaterial({
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      uniforms: this.uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(600, 32, 24), material);
    this.mesh.renderOrder = -1;
    this.mesh.frustumCulled = false;
  }

  /** 按地图主题切换天空渐变，保持天空/雾/背景同源 */
  applyTheme(theme: MapTheme): void {
    this.uniforms.uZenith.value.setHex(theme.skyTop);
    this.uniforms.uHorizon.value.setHex(theme.skyBottom);
    this.uniforms.uGround.value.setHex(theme.fog);
    this.uniforms.uSunColor.value.setHex(0xfff4d6);
  }

  /** 每帧：推进时间并让天空球跟随相机，保证球心始终是相机 */
  update(dt: number, cameraPosition: THREE.Vector3): void {
    this.uniforms.uTime.value += dt;
    this.mesh.position.copy(cameraPosition);
  }
}
