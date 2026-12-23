import { createRoot } from 'react-dom/client';
import { Banner, Button } from '@douyinfe/semi-ui';
import initEngine, * as rawEngine from '@axclogo/decision-engine/web';
import engineWasmUrl from '@axclogo/decision-engine/web/axc_decision_engine_wasm_bg.wasm?url';
import '@douyinfe/semi-ui/dist/css/semi.min.css';
import '../src/styles.css';
import './styles.css';
import { DemoWorkbench } from './DemoApp';
import { createHttpClient } from '../src/client';
import { loadDecisionEngine } from '../scripts/adapt-engine';

const root = document.getElementById('root');
if (!root) throw new Error('Demo root element #root is missing');
const container: HTMLElement = root;

async function start() {
  container.textContent = '正在加载决策引擎…';
  try {
    await initEngine(engineWasmUrl);
    const engine = await loadDecisionEngine({ load: async () => rawEngine as never });
    const client = createHttpClient({ base: '/api' });
    createRoot(container).render(<DemoWorkbench client={client} engine={engine} />);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    createRoot(container).render(<Banner type="danger" description={<div>{message} <Button onClick={() => location.reload()}>重试</Button></div>} />);
  }
}
void start();
