import { ResponsiblePlaySessionMonitor } from "@/components/ResponsiblePlay";
import ReferralInvite from '@/components/ReferralInvite';
import { useWallet } from "@solana/wallet-adapter-react";
import ProfilePanel from "@/components/ProfilePanel";
import TransactionsPanel from "@/components/TransactionsPanel";
import DripzRewardsPanel from "@/components/Dripztkn";
import LeaderboardPage from "@/components/leaderboard";
import WeeklyLeaderboard from "@/components/weeklylb";
import FairnessPage from "@/pages/fairness";
import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import SiteCopyright from "@/components/SiteCopyright";
import { useState, type ReactNode } from "react";

import { Navigation, SolanaWalletProvider } from "@/components/navigation";
import Home from "@/pages/home";
import RecoveryClaims from "@/components/RecoveryClaims";
import { Navigate } from "react-router-dom";
import { transactionsEnabled, localReadOnlyPreview, tokenEnabled } from "@/solana/deployment";
import CoinFlip from "@/pages/coinflip";
import ChatSidebar from "@/components/ChatSideBar";
import DailyCasePage from "@/pages/dailycase";
// Maintenance
import {
  MaintenanceProvider,
  useMaintenance,
} from "@/maintenance/MaintenanceProvider";

/**
 * MaintenanceGate (used on game routes and $DRIPZ)
 * - blur page content + show ONE centered modern maintenance card
 * - overlay is visual-only (pointerEvents none) so wallet modals are always clickable & above
 * - overlay zIndex kept low so ChatSidebar can sit visually above when opened
 */
function MaintenanceGate({
  children,
  forceEnabled,
}: {
  children: ReactNode;
  forceEnabled?: boolean;
}) {
  const { enabled, message, gifSrc } = useMaintenance();
  const [gifOk, setGifOk] = useState(true);

  const active = forceEnabled === undefined ? !!enabled : !!forceEnabled;

  if (!active) return <>{children}</>;

  return (
    <div style={{ position: "relative", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          filter: "blur(2px)",
          opacity: 0.23,
          pointerEvents: "none",
          height: "100%",
        }}
      >
        {children}
      </div>

      <div
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 50, // low: chat can overlay above it
          display: "grid",
          placeItems: "center",
          padding: 18,
          background:
            "radial-gradient(1200px 600px at 50% 15%, rgba(255,255,255,0.08), rgba(0,0,0,0) 60%), rgba(0,0,0,0.22)",
          pointerEvents: "none",
        }}
      >
        {/* modern "glass" card with gradient border */}
        <div style={{ position: "relative", width: "min(560px, 92vw)" }}>
          <div
            style={{
              position: "absolute",
              inset: -1,
              borderRadius: 22,
              background:
                "linear-gradient(135deg, rgba(255,255,255,0.22), rgba(255,255,255,0.05), rgba(255,255,255,0.16))",
              filter: "blur(0px)",
              opacity: 0.9,
            }}
          />
          <div
            style={{
              position: "relative",
              borderRadius: 22,
              padding: 18,
              background:
                "linear-gradient(180deg, rgba(14,14,16,0.72), rgba(14,14,16,0.55))",
              border: "1px solid rgba(255,255,255,0.10)",
              boxShadow:
                "0 20px 60px rgba(0,0,0,0.55), 0 2px 0 rgba(255,255,255,0.04) inset",
              backdropFilter: "blur(14px)",
              WebkitBackdropFilter: "blur(14px)",
              textAlign: "center",
              overflow: "hidden",
            }}
          >
            {/* subtle shimmer */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                background:
                  "linear-gradient(110deg, rgba(255,255,255,0) 20%, rgba(255,255,255,0.06) 45%, rgba(255,255,255,0) 70%)",
                transform: "translateX(-40%)",
                animation: "dripzMaintShimmer 3.2s ease-in-out infinite",
                pointerEvents: "none",
              }}
            />

            {/* status pill */}
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 10px",
                borderRadius: 999,
                fontWeight: 900,
                fontSize: 12,
                letterSpacing: 0.3,
                background: "rgba(255,255,255,0.07)",
                border: "1px solid rgba(255,255,255,0.10)",
                color: "rgba(255,255,255,0.90)",
                marginBottom: 12,
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  background: "rgba(255, 214, 0, 0.95)",
                  boxShadow: "0 0 14px rgba(255, 214, 0, 0.55)",
                  animation: "dripzMaintPulse 1.2s ease-in-out infinite",
                }}
              />
              UNDER MAINTENANCE
            </div>

            {/* GIF */}
            {gifSrc && gifOk ? (
              <img
                src={gifSrc}
                alt="Under maintenance"
                onError={() => setGifOk(false)}
                style={{
                  width: "min(260px, 64vw)",
                  height: "auto",
                  borderRadius: 16,
                  display: "block",
                  margin: "0 auto 12px",
                  boxShadow: "0 14px 40px rgba(0,0,0,0.55)",
                }}
              />
            ) : null}

            {/* message */}
            <div
              style={{
                fontWeight: 950,
                fontSize: 18,
                lineHeight: 1.25,
                color: "rgba(255,255,255,0.96)",
              }}
            >
              {message}
            </div>

            <div
              style={{
                marginTop: 8,
                fontSize: 13,
                fontWeight: 650,
                color: "rgba(255,255,255,0.70)",
              }}
            >
              We’ll be back soon!!!
            </div>

            {!gifOk ? (
              <div
                style={{
                  marginTop: 10,
                  fontSize: 12,
                  opacity: 0.75,
                  fontWeight: 700,
                }}
              >
                (maintenance gif not found)
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <style>{`
        @keyframes dripzMaintShimmer {
          0% { transform: translateX(-60%); opacity: 0.25; }
          50% { transform: translateX(60%); opacity: 0.55; }
          100% { transform: translateX(140%); opacity: 0.25; }
        }
        @keyframes dripzMaintPulse {
          0%, 100% { transform: scale(0.9); opacity: 0.65; }
          50% { transform: scale(1.15); opacity: 1; }
        }
      `}</style>
    </div>
  );
}

function AppShell() {
  const {publicKey} = useWallet();
  const walletKey = publicKey?.toBase58() || "disconnected";
  const { enabled: maintEnabled } = useMaintenance();
  const location = useLocation();
  const path = location.pathname || "/";

  const envBool = (v: any) => {
    const s = String(v ?? "").trim().toLowerCase();
    return s === "1" || s === "true" || s === "yes" || s === "on";
  };

  // ✅ Separate toggle for $DRIPZ page maintenance
  const maintDripzEnabled = envBool(
    import.meta.env.VITE_MAINTENANCE_DRIPZ_ENABLED
  );

  // Maintenance overlay on game routes only:
  const isMaintRoute =
    path === "/" || path.startsWith("/jackpot") || path.startsWith("/coinflip");

  const isDripzRoute = path.startsWith("/dripztkn");
  const showDripzMaint = maintDripzEnabled && isDripzRoute;


  // Only lock scroll on RIGHT panel during maintenance game routes
  const rightPanelScrollY =
    (maintEnabled && isMaintRoute) || showDripzMaint ? "hidden" : "auto";

  return (
    <>
      <ResponsiblePlaySessionMonitor />
      <Navigation />
      {localReadOnlyPreview && <div role="status" style={{position:"fixed",bottom:8,left:"50%",transform:"translateX(-50%)",zIndex:10000,background:"#1b1437",border:"1px solid #9173df",borderRadius:12,color:"#eee8ff",padding:"8px 14px",fontSize:12,pointerEvents:"none",textAlign:"center"}}>LOCAL MAINNET PREVIEW · wallets disabled · token, chat and archive not connected</div>}

      <div
        style={{
          display: "flex",
          height: "calc(100vh - 64px)",
          overflow: "hidden",
        }}
      >
        {/* chat above maintenance overlay when opened */}
        <div style={{ position: "relative", zIndex: 5000 }}>
          <ChatSidebar />
        </div>


        <div style={{ flex: 1, overflow: "hidden" }}>
          <div style={{ height: "100%", overflowY: rightPanelScrollY as any }}>
            <Routes>
              <Route path="/" element={<MaintenanceGate><Home /></MaintenanceGate>} />
              <Route path="/jackpot" element={<MaintenanceGate><Home /></MaintenanceGate>} />
              <Route path="/coinflip" element={<MaintenanceGate><CoinFlip /></MaintenanceGate>} />
              <Route path="/profile" element={<ProfilePanel key={walletKey} />} />
              <Route path="/transactions" element={<TransactionsPanel key={walletKey} />} />
              <Route path="/dripztkn" element={!tokenEnabled ? <section style={{padding:32,textAlign:"center"}}><h2>$DRIPZ</h2><p>Token launch coming later.</p><p>XP is recorded after eligible games settle. Conversion and staking are not available yet.</p></section> : <MaintenanceGate forceEnabled={maintDripzEnabled}><DripzRewardsPanel key={walletKey} /></MaintenanceGate>} />
              <Route path="/dailycase" element={<DailyCasePage />} />
              <Route path="/leaderboard" element={<LeaderboardPage />} />
              <Route path="/weeklylb" element={<WeeklyLeaderboard />} />
              <Route path="/fairness" element={<FairnessPage />} />
              <Route path="/weekly-claims" element={<RecoveryClaims kind="weekly" />} />
              <Route path="/cases" element={<Navigate to="/dailycase" replace />} />
              <Route path="/airdrop" element={<RecoveryClaims kind="airdrop" />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            {!transactionsEnabled && <p role="status" style={{textAlign:"center",color:"#d4c7f7",padding:"8px 16px"}}>Mainnet read-only mode · wallet transactions are disabled.</p>}
            <SiteCopyright />
          </div>
        </div>
      </div>

      {/* Ensure wallet modals always sit above everything visually */}
      <style>{`
        .wallet-adapter-modal-overlay,
        .wallet-adapter-modal-wrapper,
        [role="dialog"],
        [aria-modal="true"] {
          z-index: 2147483000 !important;
        }
      `}</style>
    </>
  );
}

function App() {
  return (
    <BrowserRouter>
      <SolanaWalletProvider>
        <MaintenanceProvider>
          <AppShell />
          <ReferralInvite />
        </MaintenanceProvider>
      </SolanaWalletProvider>
    </BrowserRouter>
  );
}

export default App;
