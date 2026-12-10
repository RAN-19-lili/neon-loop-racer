import * as THREE from 'three';

/**
 * 地面积雪着色，移植自 SnowSystemThreeJS/src/main.js 的雪相关片段。
 * 世界空间 FBM 决定积雪覆盖，积雪区提亮冷白、压低粗糙度、叠加起伏与冰晶闪光。
 * 不移植湖面：赛道不需要冰湖，避免地面出现与赛道无关的凹陷。
 */
export const snowShared = {
  uTime: { value: 0 },
  uWind: { value: new THREE.Vector3(1.2, 0, 0.5) },
};

export const snowUniforms: Record<string, THREE.IUniform> = {
  uSnowScale: { value: 0.055 },
  uSnowSeed: { value: new THREE.Vector2(8.3, 2.1) },
  uSnowCoverage: { value: 0.72 },
  uSnowEdge: { value: 0.14 },
  uSnowColor: { value: new THREE.Color(0xeaf1ff) },
  uSnowRoughness: { value: 0.86 },
  // 地面基准 y=-0.12，路面 y=0.015；积雪厚度必须小于 0.135，
  // 否则隆起会穿过沥青把赛道“埋住”。这里留足余量，只做薄雪景。
  uSnowDepth: { value: 0.08 },
  uSnowBumpScale: { value: 0.12 },
  uSnowBumpStrength: { value: 0.55 },
  uSparkle: { value: 0.42 },
  uSparkleScale: { value: 85 },
  uTime: snowShared.uTime,
  uWind: snowShared.uWind,
};

const NOISE_FUNCTIONS = /* glsl */ `
vec3 permute(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439,
                     -0.577350269189626, 0.024390243902439);
  vec2 i  = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m; m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x  = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}
float fbm(vec2 p) {
  float value = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 5; i++) {
    value += amp * snoise(p);
    p *= 2.0;
    amp *= 0.5;
  }
  return value;
}
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}
`;

const SNOW_FUNCTIONS = /* glsl */ `
uniform float uSnowScale;
uniform vec2 uSnowSeed;
uniform float uSnowCoverage;
uniform float uSnowEdge;
uniform vec3 uSnowColor;
uniform float uSnowRoughness;
uniform float uSnowDepth;
uniform float uSnowBumpScale;
uniform float uSnowBumpStrength;
uniform float uSparkle;
uniform float uSparkleScale;
uniform float uTime;
uniform vec3 uWind;

float snowMaskAt(vec2 worldXZ) {
  vec2 p = worldXZ * uSnowScale + uSnowSeed;
  float n = fbm(p) * 0.5 + 0.5;
  float threshold = 1.0 - uSnowCoverage;
  return smoothstep(threshold - uSnowEdge, threshold + uSnowEdge, n);
}
float snowHeightAt(vec2 worldXZ) {
  float mask = snowMaskAt(worldXZ);
  float drift = fbm(worldXZ * uSnowBumpScale + uWind.xz * uTime * 0.01) * 0.5 + 0.5;
  float h = mask * (1.0 - 0.4 * uSnowBumpStrength + 0.4 * uSnowBumpStrength * drift);
  return uSnowDepth * h;
}
vec3 snowSurfaceNormal(vec2 worldXZ) {
  float e = 0.35;
  float h0 = snowHeightAt(worldXZ);
  float hx = snowHeightAt(worldXZ + vec2(e, 0.0));
  float hz = snowHeightAt(worldXZ + vec2(0.0, e));
  vec2 grad = vec2(hx - h0, hz - h0) / e;
  return normalize(vec3(-grad.x, 1.0, -grad.y));
}
`;

const SNOW_INJECT = NOISE_FUNCTIONS + SNOW_FUNCTIONS;

/** 给雪地地面材质加上世界空间积雪着色；只用于 snow 地图。 */
export function applySnowGroundShader(material: THREE.MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, snowUniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vWorldPosition;\n${SNOW_INJECT}`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec2 snowXZ = (modelMatrix * vec4(transformed, 1.0)).xz;
        transformed.y += snowHeightAt(snowXZ);
        vWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vWorldPosition;\n${SNOW_INJECT}`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float snowMask = snowMaskAt(vWorldPosition.xz);
        float snowShade = 0.86 + 0.14 * (fbm(vWorldPosition.xz * uSnowBumpScale * 2.0) * 0.5 + 0.5);
        vec3 snowAlbedo = uSnowColor * snowShade;
        float sp = hash21(floor(vWorldPosition.xz * uSparkleScale));
        float twinkle = 0.5 + 0.5 * sin(uTime * 3.0 + sp * 30.0);
        float sparkle = step(0.985, sp) * twinkle * uSparkle;
        snowAlbedo += sparkle;
        diffuseColor.rgb = mix(diffuseColor.rgb, snowAlbedo, snowMask);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, uSnowRoughness, snowMask);
        roughnessFactor = mix(roughnessFactor, 0.12, sparkle * snowMask);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec3 snowNormal = snowSurfaceNormal(vWorldPosition.xz);
        vec3 snowView = normalize((viewMatrix * vec4(snowNormal, 0.0)).xyz);
        normal = normalize(mix(normal, snowView, snowMask * 0.55));`,
      );
  };
  material.customProgramCacheKey = () => 'snow-ground-v1';
}
