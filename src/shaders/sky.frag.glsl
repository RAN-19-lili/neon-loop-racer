// 天空穹顶 · 片元着色器（白天模式）
// 图形学考点：
//   1. 大气散射近似（瑞利相函数决定天空蓝、Mie 前向散射决定太阳光晕）
//   2. 程序化噪声：fbm 分形布朗运动生成体积感白云
//   3. 色调映射前的 HDR 颜色合成（渲染器统一 ACES）
uniform float uTime;
uniform vec3 uSunDir;       // 太阳方向（与场景主光一致）
uniform vec3 uZenith;       // 天顶色（白天：明亮蓝）
uniform vec3 uHorizon;      // 地平线色（白天：浅蓝白）
uniform vec3 uSunColor;     // 太阳/光晕色
uniform vec3 uGround;       // 地平线以下（远处地面衔接色）

varying vec3 vWorldDir;

const float PI = 3.14159265359;

// 3D 哈希：噪声种子
float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

// 值噪声：三线性插值的 3D 噪声
float valueNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0, 0, 0));
  float n100 = hash31(i + vec3(1, 0, 0));
  float n010 = hash31(i + vec3(0, 1, 0));
  float n110 = hash31(i + vec3(1, 1, 0));
  float n001 = hash31(i + vec3(0, 0, 1));
  float n101 = hash31(i + vec3(1, 0, 1));
  float n011 = hash31(i + vec3(0, 1, 1));
  float n111 = hash31(i + vec3(1, 1, 1));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

// 分形布朗运动：多层噪声叠加，形成云朵絮状细节
float fbm(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += amp * valueNoise(p);
    p *= 2.02;
    amp *= 0.5;
  }
  return sum;
}

// 主云层密度：fbm 主体 + 高频细节（菜花状絮状边缘）
float cloudDensity(vec3 p) {
  return fbm(p) + valueNoise(p * 4.2) * 0.12;
}

// 廉价的薄云密度：两层值噪声，供高层云与自阴影采样，避免满屏多次 fbm
float cloudLite(vec3 p) {
  return valueNoise(p) * 0.62 + valueNoise(p * 2.35) * 0.28;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  float up = dir.y; // -1（下）~ 1（天顶）
  vec3 sun = normalize(uSunDir);
  float cosSun = dot(dir, sun);

  // ---- 大气渐变：地平线浅蓝白 → 天顶深蓝（高空更饱和，低空过渡更柔） ----
  float h = clamp(up, 0.0, 1.0);
  vec3 lowerSky = mix(uHorizon, uZenith, pow(h, 0.35)); // 旧值 0.55：让蓝色下探到更低仰角
  vec3 zenithDeep = uZenith * 0.72; // 天顶更深，形成自然的臭氧层吸收感
  vec3 sky = mix(lowerSky, zenithDeep, smoothstep(0.45, 1.0, h) * 0.55);

  // ---- 瑞利散射：太阳附近整体提亮，低空散射更强（贴近地平线偏暖） ----
  float rayleigh = 0.08 * (1.0 + cosSun * cosSun); // 旧值 0.12：减少全天空暖白散射，保留蓝色
  sky += uSunColor * rayleigh * smoothstep(-0.1, 0.7, up);

  // ---- Mie 前向散射：太阳周围光晕（白天更柔和） ----
  float mieTight = pow(max(cosSun, 0.0), 200.0);
  float mieWide = pow(max(cosSun, 0.0), 10.0);
  sky += uSunColor * (mieTight * 1.1 + mieWide * 0.22);

  // ---- 太阳本体圆盘 ----
  float disk = smoothstep(0.9985, 0.9995, cosSun);
  sky += uSunColor * disk * 1.8;

  // ---- 云层：球面方向映射，压缩 y 让云水平铺展 ----
  // 两层不同缩放与风速形成视差：低层厚而慢，高层薄而快
  vec3 lowP = vec3(dir.x * 2.6, dir.y * 5.5, dir.z * 2.6)
    + vec3(uTime * 0.010, 0.0, uTime * 0.006);
  vec3 highP = vec3(dir.x * 1.5, dir.y * 3.2, dir.z * 1.5)
    + vec3(uTime * 0.018, 0.0, uTime * 0.011) + 17.3;

  float lowD = cloudDensity(lowP);
  float highD = cloudLite(highP);
  float lowMask = smoothstep(0.50, 0.68, lowD) * smoothstep(-0.02, 0.22, up);
  float highMask = smoothstep(0.48, 0.62, highD) * smoothstep(0.05, 0.30, up) * 0.55;

  // 体积自阴影：朝太阳方向再采一次密度，迎光面亮、背光面压暗（加强立体感）
  float lit = cloudLite(lowP + sun * 0.9);
  float shadow = clamp(0.50 + (lowD - lit * 1.6) * 2.8, 0.28, 1.0); // 云底自阴影再拉开

  // 云底偏灰、云顶与向阳面偏白，底部更暗以凸显体积
  float sunFacing = clamp(up * 1.6 + pow(max(cosSun, 0.0), 3.0) * 0.4, 0.0, 1.0);
  float underLight = mix(0.72, 1.0, smoothstep(0.0, 0.35, up)); // 近地平线云底压暗
  vec3 cloudShade = mix(vec3(0.52, 0.60, 0.72), vec3(1.0, 0.99, 0.96), sunFacing * shadow) * underLight;
  // 银边：云层向阳侧边缘受阳光穿透（forward scattering）
  float silver = pow(max(cosSun, 0.0), 8.0) * smoothstep(0.60, 0.74, lowD); // 银边范围收窄
  cloudShade += uSunColor * silver * 0.42;
  // 高层薄云：更淡、偏冷，叠在底层之上（压暗背光侧，拉开两层云层次）
  vec3 highShade = mix(vec3(0.62, 0.70, 0.82), vec3(1.0), sunFacing) * 0.88;

  sky = mix(sky, highShade, highMask);
  sky = mix(sky, cloudShade, lowMask * 0.72); // 旧值 0.85：少遮一点蓝天

  // ---- 地平线辉光带：贴地面一道浅色雾光，衔接场景雾 ----
  float horizon = exp(-pow(up * 11.0, 2.0));
  sky += uHorizon * horizon * 0.15; // 压白第二批：旧值 0.25，减弱地平线灰白辉光

  // ---- 地平线以下：过渡到与雾一致的地面色 ----
  float below = smoothstep(0.0, -0.12, up);
  sky = mix(sky, uGround, below);

  gl_FragColor = vec4(sky, 1.0);
}
