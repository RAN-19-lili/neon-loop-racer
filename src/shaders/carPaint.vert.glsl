// 车漆材质 · 顶点着色器
// 图形学考点：模型/视图/投影矩阵变换、法线矩阵、varying 插值
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vViewDir;
varying vec3 vLocalPos;   // 模型空间坐标：扫光用它，车身移动/转向时不会跳变闪烁

void main() {
  // 顶点变换：模型空间 -> 世界空间 -> 裁剪空间
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vLocalPos = position;

  // 法线用模型矩阵左上 3x3 变换到世界空间（本场景车身无缩放，可直接用）
  vWorldNormal = normalize(mat3(modelMatrix) * normal);

  // 视线方向：从表面点指向相机，用于片元阶段的菲涅尔与反射
  vViewDir = normalize(cameraPosition - worldPos.xyz);

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
