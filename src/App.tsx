import {
  BrowserRouter,
  HashRouter,
  Routes,
  Route,
} from 'react-router-dom';
import PopupPage from './pages/PopupPage';
import StandardPage from './pages/StandardPage';

const Router = import.meta.env.DEV ? BrowserRouter : HashRouter;

export default function App() {
  return (
    <Router>
      <Routes>
        <Route path="/popup" element={<PopupPage />} />
        <Route path="/" element={<StandardPage />} />
      </Routes>
    </Router>
  );
}
