// 赛道表面 · 顶点着色器
// 图形学考点：顶点变换、法线变换、顶点噪声位移、插值 varying
uniform float uTime;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormal;

void main() {
  vUv = uv;

  // 顶点噪声：给路面做极轻微的起伏，避免绝对平面（幅度不影响驾驶）
  float wave = sin(position.x * 0.35 + uTime * 0.8) * 0.035
             + sin(position.z * 0.28 - uTime * 0.6) * 0.025;
  vec3 displaced = position + normal * wave;

  // 顶点变换：模型空间 -> 世界空间 -> 裁剪空间
  vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
  vWorldPos = worldPos.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
