// 天空穹顶 · 顶点着色器
// 图形学考点：把天空球顶点的世界方向传给片元，做基于方向的大气散射
varying vec3 vWorldDir;

void main() {
  // 球体以相机为中心（每帧同步 position），顶点坐标即视线方向
  vWorldDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
