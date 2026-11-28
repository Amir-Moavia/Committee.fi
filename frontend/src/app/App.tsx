import { Activity, ArrowUpRight, CircleHelp } from "lucide-react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { ToastShelf, useDeployment } from "./providers";
import { WalletButton } from "../components/WalletButton";
import { DashboardPage } from "../pages/DashboardPage";
import { LandingPage } from "../pages/LandingPage";
import { FUJI_CHAIN_ID } from "../config/network";
import { shortAddress } from "../lib/formatters";

function Navigation() {
  const location = useLocation();
  const deployment = useDeployment();
  const onLanding = location.pathname === "/";

  return (
    <>
      <div className="testnet-strip">
        <span className="pulse-dot" />
        AVALANCHE FUJI TESTNET
        <span className="strip-divider">·</span>
        Mock assets only — no real funds
        <span className="hidden sm:inline">
          <span className="strip-divider">·</span> Chain ID {FUJI_CHAIN_ID}
        </span>
      </div>
      <header className={`top-nav ${onLanding ? "top-nav-landing" : ""}`}>
        <Link to="/" className="brand-lockup" aria-label="Committee.fi home">
          <span className="brand-mark">C</span>
          <span className="brand-name">
            committee<span>.fi</span>
          </span>
        </Link>
        <nav className="main-nav" aria-label="Main navigation">
          <Link className={onLanding ? "nav-link nav-link-active" : "nav-link"} to="/">
            Overview
          </Link>
          <Link
            className={location.pathname !== "/" ? "nav-link nav-link-active" : "nav-link"}
            to="/dashboard"
          >
            Dashboard
          </Link>
        </nav>
        <div className="nav-actions">
          {deployment.configured && (
            <span className="deployment-indicator">
              <span className="online-dot" />
              <span className="hidden md:inline">
                {shortAddress(deployment.addresses.committeeAddress)}
              </span>
              <Activity className="md:hidden" size={15} />
            </span>
          )}
          <WalletButton />
        </div>
      </header>
    </>
  );
}

function NotFound() {
  return (
    <main className="empty-panel mx-auto my-16 max-w-xl">
      <CircleHelp className="text-emerald-700" size={28} />
      <h1 className="mt-4 text-xl font-bold text-slate-900">Page not found</h1>
      <p className="mt-2 text-sm text-slate-500">That Committee.fi route does not exist.</p>
      <Link className="button button-primary mt-6" to="/dashboard">
        Go to dashboard <ArrowUpRight size={15} />
      </Link>
    </main>
  );
}

export function App() {
  return (
    <div className="app-frame">
      <Navigation />
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/committees/:address" element={<Navigate to="/dashboard" replace />} />
        <Route path="/committees" element={<Navigate to="/dashboard" replace />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
      <ToastShelf />
    </div>
  );
}
