import { render } from 'preact';
import { App } from './App';
import { detectLanguage, loadLanguage } from './i18n';
import './styles.css';

const mount = () => render(<App />, document.getElementById('app')!);
// Load the TV's own language first, so the first frame is already translated; never block start-up on it.
loadLanguage(detectLanguage()).then(mount, mount);
