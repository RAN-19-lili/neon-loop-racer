// 地面点阵 · 顶点着色器
// 图形学考点：模型/视图/投影矩阵变换、varying 纹理坐标插值
// 一个大平面铺满整个场景，把世界坐标 xz 作为 uv 传给片元着色器画点阵。
varying vec2 vWorldXZ;

void main() {
  // position 已是平面局部坐标（平面在 xz 上，未旋转前是 xy），
  // 用 modelMatrix 变换到世界空间，取 x/z 分量作为点阵坐标。
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldXZ = worldPos.xz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
