// 氮气尾焰 · 顶点着色器
// 图形学考点：程序化噪声扰动的顶点位移。锥体本地 Y 为长度方向，
// 沿 Y 越高（越靠火焰尖端）扰动越大，模拟火舌随时间抖动拉伸。
uniform float uTime;
uniform float uStretch;

varying float vHeight;

// 一维哈希：给每团火焰不同抖动相位
float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  return fract(p * (p + p));
}

void main() {
  // cone 几何体本地 y ∈ [-0.5, 0.5]（ConeGeometry 高度 1），归一化到 0~1
  float h = clamp(position.y + 0.5, 0.0, 1.0);
  vHeight = h;

  vec3 pos = position;
  // 尖端（h→1）抖动最大，根部几乎不动；三个不同频率叠加出湍流感
  float t = uTime;
  float wobble = sin(t * 9.0 + h * 6.0) * 0.10
    + sin(t * 17.0 + h * 11.0) * 0.045
    + (hash11(t * 3.0) - 0.5) * 0.06;
  float tip = h * h;
  pos.x += wobble * tip;
  pos.z += cos(t * 8.0 + h * 7.0) * 0.08 * tip;
  // 沿长度方向拉伸（外部按速度/闪烁传入）
  pos.y *= uStretch;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
