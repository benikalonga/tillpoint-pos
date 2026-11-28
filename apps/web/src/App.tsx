import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout, type NavItem } from './components/Layout';
import { Receipts } from './pages/Receipts';
import { Sell } from './pages/Sell';
import { Settings } from './pages/Settings';
import { ShiftPage } from './pages/Shift';
import { SyncIssues } from './pages/SyncIssues';

const NAV: NavItem[] = [
  { to: '/', label: 'Sell' },
  { to: '/receipts', label: 'Receipts' },
  { to: '/shift', label: 'Shift' },
  { to: '/sync', label: 'Sync' },
  { to: '/settings', label: 'Settings' },
];

export function App() {
  return (
    <Layout title="TillPoint" nav={NAV}>
      <Routes>
        <Route path="/" element={<Sell />} />
        <Route path="/receipts" element={<Receipts />} />
        <Route path="/shift" element={<ShiftPage />} />
        <Route path="/sync" element={<SyncIssues />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
