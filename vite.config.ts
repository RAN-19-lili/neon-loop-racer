import { defineConfig } from 'vite';

// base 使用相对路径，方便打包后部署到任意静态托管目录
export default defineConfig({
  base: './',
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
  },
});
