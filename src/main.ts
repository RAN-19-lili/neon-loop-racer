import { AssetLoader } from './core/AssetLoader';
import { Game } from './core/Game';

const sceneRoot = document.getElementById('scene');
const uiRoot = document.getElementById('ui');

if (!sceneRoot || !uiRoot) {
  throw new Error('缺少 #scene 或 #ui 挂载点');
}

/** 异步启动：先加载 Kenney GLB 素材，再构造场景与游戏，避免场景搭建时模型还没就绪 */
async function bootstrap(): Promise<void> {
  const loading = document.createElement('div');
  loading.textContent = '正在加载赛道素材…';
  loading.style.cssText =
    'position:fixed;inset:0;display:grid;place-items:center;background:#070914;' +
    'color:#00e5ff;font:600 18px system-ui,sans-serif;z-index:9999;letter-spacing:1px;';
  document.body.appendChild(loading);

  try {
    await AssetLoader.loadAll();
    loading.remove();
    new Game(sceneRoot!, uiRoot!).start();
  } catch (error) {
    loading.textContent = `素材加载失败：${String(error)}`;
    loading.style.color = '#ff476f';
    console.error(error);
  }
}

void bootstrap();
