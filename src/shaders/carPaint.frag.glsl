// 车漆材质 · 片元着色器
// 图形学考点：PBR 材质模型（Cook-Torrance 近似）、菲涅尔、环境反射、扫过流光
uniform float uTime;
uniform vec3 uBaseColor;      // 车漆基色
uniform float uMetalness;     // 金属度
uniform float uRoughness;     // 粗糙度
uniform vec3 uEnvTint;        // 环境反射染色
uniform float uSweepStrength; // 扫光强度
uniform float uEmissive;      // 自发光强度（尾翼/车灯）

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

// 程序化环境反射：用反射向量 y 分量做天/地渐变，模拟环境贴图
vec3 sampleEnvironment(vec3 reflectDir) {
  float t = clamp(reflectDir.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 sky = mix(vec3(0.02, 0.03, 0.09), vec3(0.35, 0.55, 0.85), t);
  // 地平线附近一道亮带，模拟霓虹灯管反射
  float horizon = exp(-pow((t - 0.5) * 8.0, 2.0));
  sky += vec3(0.8, 0.25, 0.55) * horizon * 0.5;
  return sky * uEnvTint;
}

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(vViewDir);
  vec3 L = normalize(vec3(0.4, 1.0, 0.3));   // 主光方向
  vec3 H = normalize(V + L);

  float NoL = max(dot(N, L), 0.0);
  float NoV = max(dot(N, V), 1e-4);
  float NoH = max(dot(N, H), 0.0);
  float VoH = max(dot(V, H), 0.0);

  // ---- 金属-粗糙度 PBR 主项 ----
  vec3 F0 = mix(vec3(0.04), uBaseColor, uMetalness);
  vec3 F = fresnelSchlick(VoH, F0);
  float D = distributionGGX(NoH, uRoughness);
  float G = geometrySchlick(NoV, uRoughness) * geometrySchlick(NoL, uRoughness);
  vec3 specular = (D * G * F) / (4.0 * NoV * NoL + 1e-4);
  vec3 kD = (vec3(1.0) - F) * (1.0 - uMetalness);
  vec3 diffuse = kD * uBaseColor / PI;

  // ---- 清漆层：车漆特有的第二层光滑高光（柔化幂次，避免移动时高光跳点闪烁）----
  float clearF = 0.04 + 0.96 * pow(1.0 - NoV, 5.0);
  vec3 clearSpec = vec3(pow(NoH, 48.0)) * clearF * 1.1;

  // ---- 环境反射：反射向量采样程序化天空 ----
  vec3 R = reflect(-V, N);
  vec3 env = sampleEnvironment(R);
  vec3 envFresnel = F0 + (max(vec3(1.0 - uRoughness), F0) - F0) * pow(1.0 - NoV, 5.0);
  vec3 indirect = env * envFresnel * (1.0 - uRoughness * 0.5);

  // ---- 扫过流光：沿车身本地长度方向平缓移动的光带 ----
  // 用模型坐标而非世界坐标：车行驶/转向时世界坐标剧变会让光带来回跳、看似闪烁。
  float sweep = sin(vLocalPos.z * 1.8 - uTime * 1.2);
  sweep = pow(max(sweep, 0.0), 8.0);
  vec3 sweepGlow = vec3(0.4, 0.9, 1.0) * sweep * uSweepStrength;

  // ---- 合成：直接光 + 间接反射 + 清漆 + 流光 + 自发光 ----
  vec3 color = (diffuse + specular) * NoL * vec3(1.0, 0.96, 0.92) * 2.2;
  color += indirect + clearSpec + sweepGlow;
  color += uBaseColor * uEmissive * 1.5;

  gl_FragColor = vec4(color, 1.0);
}
