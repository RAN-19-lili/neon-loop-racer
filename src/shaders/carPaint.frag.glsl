// 车漆材质 · 片元着色器
// 图形学考点：
//   1. PBR 材质模型（Cook-Torrance 近似：GGX 分布 + Schlick 几何 + 菲涅尔）
//   2. 双光源（主光 + 冷色补光）与金属漆多层高光
//   3. 库贝克-芒塞尔色变（Kubelka-Munk 近似）：金属漆随视角偏转的色相翻转
//   4. 程序化环境反射（模拟摄影棚灯带）与清漆层第二高光
//   5. 沿车长扫过的流光（模型空间，避免行驶时抖动闪烁）
uniform float uTime;
uniform vec3 uBaseColor;      // 车漆基色
uniform float uMetalness;     // 金属度
uniform float uRoughness;     // 粗糙度
uniform vec3 uEnvTint;        // 环境反射染色
uniform float uSweepStrength; // 扫光强度
uniform float uSpeed;         // 车速（m/s），只微调视觉扫光
uniform float uEmissive;      // 自发光强度（尾翼/车灯）
uniform samplerCube uEnvMap;  // 真实天空环境贴图（Scene 一次性烘焙）

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vViewDir;
varying vec3 vLocalPos;

const float PI = 3.14159265359;

// GGX 法线分布函数：描述微法线分布，粗糙度越小高光越集中
float distributionGGX(float NoH, float rough) {
  float a = rough * rough;
  float a2 = a * a;
  float d = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d + 1e-5);
}

// Schlick-GGX 几何项：模拟微表面自遮挡
float geometrySchlick(float NoX, float rough) {
  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  return NoX / (NoX * (1.0 - k) + k + 1e-5);
}

// Schlick 菲涅尔近似：视线掠射角反射率升高
vec3 fresnelSchlick(float cosTheta, vec3 F0) {
  return F0 + (1.0 - F0) * pow(1.0 - cosTheta, 5.0);
}

// 程序化环境反射：用反射向量做天/地渐变 + 模拟摄影棚条形灯带，
// 无需真实环境贴图即可让金属漆面出现随视角流动的高光条。
vec3 sampleEnvironment(vec3 reflectDir) {
  float t = clamp(reflectDir.y * 0.5 + 0.5, 0.0, 1.0);
  // 真实天空环境反射（Scene 一次性烘焙的 CubeTexture，随反射方向变化）
  vec3 sky = textureCube(uEnvMap, reflectDir).rgb;
  // 程序化棚拍灯带作弱补充，保留金属漆高光条但不过曝
  float band = pow(max(sin(reflectDir.y * 9.0 + reflectDir.x * 2.0), 0.0), 22.0);
  sky += vec3(1.0, 0.98, 0.92) * band * 0.22;
  float band2 = pow(max(sin(reflectDir.y * 5.0 - 1.2), 0.0), 40.0);
  sky += vec3(0.55, 0.75, 1.0) * band2 * 0.14;
  // 上半球补一点天顶蓝，避免金属漆反射发灰
  sky += vec3(0.05, 0.12, 0.22) * smoothstep(0.1, 0.9, reflectDir.y) * 0.35;
  return sky * uEnvTint;
}

// 库贝克-芒塞尔近似：掠射角下金属漆向补色翻转（flop），
// 这是金属漆区别于普通塑料漆的关键视觉特征。
vec3 metalFlop(vec3 base, float facing) {
  vec3 flopTint = vec3(base.b * 0.55 + 0.25, base.g * 0.5 + 0.2, base.r * 0.7 + 0.35);
  return mix(flopTint, base, smoothstep(0.0, 0.75, facing));
}

// 单光源 Cook-Torrance 贡献（供主光/补光复用）
vec3 shadeLight(vec3 N, vec3 V, vec3 L, vec3 albedo, vec3 F0, float rough, out float NoL) {
  vec3 H = normalize(V + L);
  NoL = max(dot(N, L), 0.0);
  float NoV = max(dot(N, V), 1e-4);
  float NoH = max(dot(N, H), 0.0);
  float VoH = max(dot(V, H), 0.0);
  vec3 F = fresnelSchlick(VoH, F0);
  float D = distributionGGX(NoH, rough);
  float G = geometrySchlick(NoV, rough) * geometrySchlick(NoL, rough);
  vec3 spec = (D * G * F) / (4.0 * NoV * NoL + 1e-4);
  vec3 kD = (vec3(1.0) - F) * (1.0 - uMetalness);
  return (kD * albedo / PI + spec) * NoL;
}

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(vViewDir);
  float NoV = max(dot(N, V), 1e-4);

  vec3 Lmain = normalize(vec3(0.4, 1.0, 0.3));    // 暖色主光（与场景太阳一致）
  vec3 Lfill = normalize(vec3(-0.6, 0.35, -0.5)); // 冷色补光，勾出背光侧轮廓

  // ---- 金属漆随视角色变（库贝克-芒塞尔近似）：正面为基色，掠射角翻转补色 ----
  vec3 albedo = metalFlop(uBaseColor, NoV);
  vec3 F0 = mix(vec3(0.04), albedo, uMetalness);

  // ---- 双光源 PBR 主项 ----
  float NoLmain, NoLfill;
  vec3 direct = shadeLight(N, V, Lmain, albedo, F0, uRoughness, NoLmain) * vec3(1.0, 0.96, 0.92) * 2.1;
  direct += shadeLight(N, V, Lfill, albedo, F0, uRoughness * 1.15, NoLfill) * vec3(0.55, 0.72, 1.0) * 0.7;

  // ---- 清漆层：车漆特有的第二层光滑高光，双光源各一层 ----
  float clearF = 0.04 + 0.96 * pow(1.0 - NoV, 5.0);
  vec3 Hmain = normalize(V + Lmain);
  vec3 Hfill = normalize(V + Lfill);
  // 清漆高光随粗糙度自然变钝，不再固定 56/40 次幂
  float clearSharp = mix(96.0, 26.0, clamp(uRoughness, 0.0, 1.0));
  float clearStrength = 1.0 - uRoughness * 0.45;
  vec3 clearSpec = vec3(pow(max(dot(N, Hmain), 0.0), clearSharp)) * clearF * 1.2 * clearStrength;
  clearSpec += vec3(0.6, 0.78, 1.0) * pow(max(dot(N, Hfill), 0.0), clearSharp * 0.7) * clearF * 0.5 * clearStrength;
  // 极细清漆颗粒，减少塑料般的完美镜面感
  float clearGrain = 0.92 + 0.08 * fract(sin(dot(vWorldPos.xz, vec2(12.9898, 78.233))) * 43758.5453);
  clearSpec *= clearGrain;

  // ---- 环境反射：反射向量采样程序化天空 ----
  vec3 R = reflect(-V, N);
  vec3 env = sampleEnvironment(R);
  vec3 envFresnel = F0 + (max(vec3(1.0 - uRoughness), F0) - F0) * pow(1.0 - NoV, 5.0);
  vec3 indirect = env * envFresnel * (1.0 - uRoughness * 0.5);

  // ---- 边缘菲涅尔冷光：掠射角勾亮车身轮廓，增强立体感 ----
  vec3 rim = vec3(0.35, 0.65, 1.0) * pow(1.0 - NoV, 4.0) * 0.55;

  // ---- 扫过流光：沿车身本地长度方向平缓移动的光带 ----
  // 用模型坐标而非世界坐标：车行驶/转向时世界坐标剧变会让光带来回跳、看似闪烁。
  float sweep = sin(vLocalPos.z * 1.8 - uTime * 1.2);
  sweep = pow(max(sweep, 0.0), 8.0);
  float sweepBoost = uSweepStrength * (1.0 + clamp(uSpeed / 42.0, 0.0, 1.0) * 0.35);
  vec3 sweepGlow = vec3(0.4, 0.9, 1.0) * sweep * sweepBoost;

  // ---- 合成：双光源直接光 + 间接反射 + 清漆 + 轮廓光 + 流光 + 自发光 ----
  vec3 color = direct + indirect + clearSpec + rim + sweepGlow;
  color += uBaseColor * uEmissive * 1.5;

  gl_FragColor = vec4(color, 1.0);
}
