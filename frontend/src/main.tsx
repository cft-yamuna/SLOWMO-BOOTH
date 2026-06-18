import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// Note: StrictMode is intentionally omitted. Its development-only double-mount
// would open two MJPEG preview streams and make them race for the exclusive
// capture device. The app's own logic already cleans up effects correctly.
ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(<App />);
