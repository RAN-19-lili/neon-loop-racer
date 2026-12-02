// 天空穹顶 · 片元着色器
// 图形学考点：
//   1. 大气散射近似（瑞利相函数决定天空蓝、Mie 前向散射决定太阳光晕）
//   2. 程序化噪声：哈希星点 + 分形布朗运动(fbm)薄云
//   3. 色调映射前的 HDR 颜色合成（渲染器统一 ACES）
uniform float uTime;
uniform vec3 uSunDir;       // 太阳方向（与场景主光一致）
uniform vec3 uZenith;       // 天顶色
uniform vec3 uHorizon;      // 地平线色
uniform vec3 uSunColor;     // 太阳/光晕色
uniform vec3 uGround;       // 地平线以下（雾/地面衔接色）

varying vec3 vWorldDir;

const float PI = 3.14159265359;

// 3D 哈希：把方向量化成星点的伪随机种子
float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

// 值噪声：三线性插值的 3D 噪声，用于薄云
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

// 分形布朗运动：多层噪声叠加，形成云的絮状细节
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

void main() {
  vec3 dir = normalize(vWorldDir);
  float up = dir.y; // -1（下）~ 1（天顶）
  vec3 sun = normalize(uSunDir);
  float cosSun = dot(dir, sun);

  // ---- 大气渐变：地平线暖 → 天顶冷，用幂次让过渡自然 ----
  float h = clamp(up, 0.0, 1.0);
  vec3 sky = mix(uHorizon, uZenith, pow(h, 0.55));

  // ---- 瑞利相函数：太阳附近整体提亮，正对太阳最强 ----
  float rayleigh = 0.06 * (1.0 + cosSun * cosSun);
  sky += uSunColor * rayleigh * smoothstep(-0.1, 0.6, up);

  // ---- Mie 前向散射：太阳周围紧致光晕 + 柔和外晕 ----
  float mieTight = pow(max(cosSun, 0.0), 220.0);
  float mieWide = pow(max(cosSun, 0.0), 12.0);
  sky += uSunColor * (mieTight * 2.4 + mieWide * 0.35);

  // ---- 太阳本体圆盘 ----
  float disk = smoothstep(0.9985, 0.9995, cosSun);
  sky += uSunColor * disk * 3.0;

  // ---- 程序化星空：仅天顶方向可见，星点带缓慢呼吸闪烁 ----
  float starMask = smoothstep(0.05, 0.45, up);
  vec3 cell = floor(dir * 260.0);
  float rnd = hash31(cell);
  // 只有少数格子发光；fractional 坐标到格子中心的距离决定点的锐利度
  vec3 frac = fract(dir * 260.0) - 0.5;
  float point = 1.0 - smoothstep(0.0, 0.16, length(frac));
  float twinkle = 0.75 + 0.25 * sin(uTime * 2.0 + rnd * 40.0);
  float star = step(0.985, rnd) * point * starMask * twinkle;
  sky += vec3(0.85, 0.92, 1.0) * star * 1.6;

  // ---- 薄云：fbm 噪声，沿风向缓慢平移，只在地平线以上显现 ----
  vec3 cloudP = dir * 3.2 + vec3(uTime * 0.012, uTime * 0.004, 0.0);
  float clouds = fbm(cloudP);
  float cloudMask = smoothstep(0.55, 0.78, clouds) * smoothstep(0.0, 0.25, up);
  // 云被太阳染色：朝向太阳的一侧偏暖
  vec3 cloudColor = mix(vec3(0.28, 0.36, 0.52), uSunColor * 0.9, pow(max(cosSun, 0.0), 4.0));
  sky = mix(sky, cloudColor, cloudMask * 0.55);

  // ---- 地平线辉光带：贴近地面一道暖色光晕，衔接场景雾 ----
  float horizon = exp(-pow(up * 12.0, 2.0));
  sky += uHorizon * horizon * 0.35;

  // ---- 地平线以下：过渡到与雾一致的地面色 ----
  float below = smoothstep(0.0, -0.12, up);
  sky = mix(sky, uGround, below);

  gl_FragColor = vec4(sky, 1.0);
}
