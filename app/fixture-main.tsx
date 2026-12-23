import { createRoot } from 'react-dom/client';
import { Banner, Button } from '@douyinfe/semi-ui';
import initEngine, * as rawEngine from '@axclogo/decision-engine/web';
import engineWasmUrl from '@axclogo/decision-engine/web/axc_decision_engine_wasm_bg.wasm?url';
import '@douyinfe/semi-ui/dist/css/semi.min.css';
import '../src/styles.css';
import './styles.css';
import { FixtureDemoRoot } from './DemoApp';

const root = document.getElementById('root');
const status = document.getElementById('fixture-engine-status');
if (!root) throw new Error('Fixture root element #root is missing');
const container: HTMLElement = root;

async function start() {
  container.textContent = '正在加载决策引擎…';
  try {
    // 始终通过 Vite ?url 加载生产 Web WASM；fixture 使用隔离内存 Client 与显式 mock 引擎。
    // Load the production Web WASM through Vite ?url; the fixture uses an isolated
    // in-memory client and explicit mock engine, never FastAPI/SQLite.
    await initEngine(engineWasmUrl);
    if (!status) throw new Error('Fixture engine status element is missing');
    status.dataset.state = 'ready';
    status.dataset.source = '@axclogo/decision-engine/web';
    status.dataset.protocolVersion = String(rawEngine.protocolVersion());
    createRoot(container).render(<FixtureDemoRoot />);
  } catch (error) {
    if (status) {
      status.dataset.state = 'error';
      status.dataset.error = error instanceof Error ? error.message : String(error);
    }
    const message = error instanceof Error ? error.message : String(error);
    createRoot(container).render(<Banner type="danger" description={<div>{message} <Button onClick={() => location.reload()}>重试</Button></div>} />);
  }
}

void start();
