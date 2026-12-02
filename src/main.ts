import { Game } from './core/Game';

const sceneRoot = document.getElementById('scene');
const uiRoot = document.getElementById('ui');

if (!sceneRoot || !uiRoot) {
  throw new Error('缺少 #scene 或 #ui 挂载点');
}

new Game(sceneRoot, uiRoot).start();
