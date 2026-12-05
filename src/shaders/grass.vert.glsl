// 程序化草叶 · 顶点着色器
// 图形学考点：InstancedMesh 实例矩阵、多层风场（阵风+摆动+微颤）、
//            按高度平方加权的顶点弯曲（根部不动、叶尖摆动最大）。
// 借鉴 threejsdemos.com 草地 demo 的通用思路，自行实现，不复制其代码。
attribute float aPhase;
attribute float aAmplitude;
attribute float aHue;

uniform float uTime;
uniform float uWind;

varying float vHeight;
varying float vHue;
varying float vFacing;

void main() {
  // 草叶几何体：宽 0.075、高 0.75，底边在 y=0；高度比 0~1
  float h = clamp(position.y / 0.75, 0.0, 1.0);
  vHeight = h;
  vHue = aHue;

  // 实例矩阵第 4 列 = 该株草的世界位置，作为阵风的相位偏移，形成成片吹过的风浪
  vec3 origin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
  // 双层阵风：大尺度风浪 + 小尺度顺风起伏，利用 aPhase/aAmplitude 拉开相位差
  float gust = sin(uTime * 0.45 + origin.x * 0.055 + origin.z * 0.04) * 0.65
    + sin(uTime * 0.23 + origin.z * 0.018) * 0.35;
  float sway = sin(uTime * 1.7 + aPhase) * 0.45;
  float flutter = sin(uTime * 5.3 + aPhase * 2.7) * 0.10;
  float wind = (gust + sway + flutter) * uWind * aAmplitude;

  // 高度平方权重：根部几乎不动，叶尖摆动最大
  float bend = wind * h * h;
  vec3 pos = position;
  pos.x += bend;
  pos.z += bend * 0.2;

  // 正对相机的面亮度变化：草叶朝向不同，明暗略有差异
  vFacing = 0.75 + 0.25 * abs(sin(aPhase));

  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(pos, 1.0);
}
