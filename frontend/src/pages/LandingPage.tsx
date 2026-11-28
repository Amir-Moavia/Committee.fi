import {
  ArrowDownRight,
  ArrowUpRight,
  BadgeCheck,
  CircleDollarSign,
  LockKeyhole,
  ShieldCheck,
  UsersRound,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useDeployment, useWallet } from "../app/providers";
import { WalletButton } from "../components/WalletButton";

const features = [
  {
    icon: UsersRound,
    title: "A familiar circle, made transparent",
    copy: "Members contribute a fixed amount each round. The payout order is set in the contract and visible to everyone.",
  },
  {
    icon: LockKeyhole,
    title: "Collateral held by code",
    copy: "Collateral and contributions are tracked on-chain. No coordinator can quietly change the ledger.",
  },
  {
    icon: ShieldCheck,
    title: "Clear deadlines and rules",
    copy: "Fuji testnet contracts enforce contribution deadlines and record round outcomes for every member.",
  },
];

export function LandingPage() {
  const deployment = useDeployment();
  const wallet = useWallet();

  return (
    <main>
      <section className="hero-panel">
        <div className="hero-grid">
          <div className="relative z-10 max-w-2xl">
            <div className="hero-kicker">
              <span className="hero-kicker-dot" />A clearer way to save together
            </div>
            <h1 className="hero-title">
              Trust the circle.
              <br />
              <span>Verify every round.</span>
            </h1>
            <p className="hero-copy">
              Committee.fi brings the traditional rotating savings circle on-chain — with a fixed
              payout order, transparent contributions, and collateral tracked by the contract.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <WalletButton />
              <Link className="button button-ghost-light" to="/dashboard">
                Open dashboard <ArrowUpRight size={16} />
              </Link>
            </div>
            <div className="hero-proof">
              <span>
                <BadgeCheck size={16} /> Avalanche Fuji
              </span>
              <span>
                <CircleDollarSign size={16} /> Test mUSDC only
              </span>
              <span>
                <LockKeyhole size={16} /> Wallet-signed transactions
              </span>
            </div>
          </div>
          <div className="hero-visual" aria-label="Illustration of a transparent savings circle">
            <div className="hero-orbit hero-orbit-one" />
            <div className="hero-orbit hero-orbit-two" />
            <div className="orbit-node node-top">01</div>
            <div className="orbit-node node-right">02</div>
            <div className="orbit-node node-bottom">03</div>
            <div className="orbit-node node-left">04</div>
            <div className="orbit-center">
              <span className="orbit-center-mark">C</span>
              <span className="orbit-center-label">one shared circle</span>
            </div>
            <div className="orbit-caption orbit-caption-top">
              <ArrowDownRight size={14} /> fixed contribution
            </div>
            <div className="orbit-caption orbit-caption-bottom">scheduled payout →</div>
          </div>
        </div>
        <div className="hero-bottom">
          <p>
            <span className="pulse-dot" /> Fuji testnet · chain ID 43113
          </p>
          <p>
            {deployment.configured
              ? "Contract addresses configured"
              : "No deployment addresses configured"}
          </p>
          <p>{wallet.account ? "Wallet connected" : "Connect a wallet to get started"}</p>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-5 py-16 sm:px-8 lg:py-20">
        <div className="grid gap-8 lg:grid-cols-[0.8fr_1.2fr] lg:items-end">
          <div>
            <p className="eyebrow">How it works</p>
            <h2 className="display-heading mt-3">
              Community saving,
              <br />
              <span>with a shared ledger.</span>
            </h2>
          </div>
          <p className="max-w-2xl text-base leading-7 text-slate-600">
            Members take turns receiving the pooled contribution. The contract handles the
            accounting and enforces the agreed schedule, while each member keeps control of their
            own wallet.
          </p>
        </div>
        <div className="mt-10 grid gap-4 md:grid-cols-3">
          {features.map(({ icon: Icon, title, copy }, index) => (
            <article className="feature-card" key={title}>
              <div className="feature-icon">
                <Icon size={20} strokeWidth={1.8} />
              </div>
              <p className="eyebrow">0{index + 1}</p>
              <h3 className="mt-3 text-lg font-bold tracking-tight text-slate-900">{title}</h3>
              <p className="mt-3 text-sm leading-6 text-slate-600">{copy}</p>
            </article>
          ))}
        </div>

        <div className="mt-8 grid gap-5 rounded-3xl border border-slate-200 bg-white p-6 sm:grid-cols-3 sm:p-8">
          <div>
            <p className="eyebrow">Contribution model</p>
            <p className="mt-2 font-semibold text-slate-900">Every active member contributes</p>
            <p className="mt-1 text-sm text-slate-500">The scheduled recipient contributes too.</p>
          </div>
          <div>
            <p className="eyebrow">Payout</p>
            <p className="mt-2 font-semibold text-slate-900">Gross pot, credited on-chain</p>
            <p className="mt-1 text-sm text-slate-500">
              Payouts are credited before the member claims.
            </p>
          </div>
          <div>
            <p className="eyebrow">Asset</p>
            <p className="mt-2 font-semibold text-slate-900">MockUSDC · 6 decimals</p>
            <p className="mt-1 text-sm text-slate-500">Testnet tokens have no real-world value.</p>
          </div>
        </div>

        <div className="mt-12 flex flex-col justify-between gap-6 rounded-3xl bg-emerald-50 p-7 sm:flex-row sm:items-center sm:p-9">
          <div>
            <p className="eyebrow text-emerald-800">Explore a deployed committee</p>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-950">
              Start with the live on-chain ledger.
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
              No CommitteeFactory or Fuji deployment manifest is present in this repository. Add
              verified contract addresses in the dashboard to load real contract data.
            </p>
          </div>
          <Link className="button button-primary shrink-0" to="/dashboard">
            Go to dashboard <ArrowUpRight size={16} />
          </Link>
        </div>
      </section>

      <footer className="site-footer">
        <span className="brand-mark brand-mark-small">C</span>
        <span>Committee.fi</span>
        <span className="footer-divider" />
        <span>Fuji testnet · Mock assets only</span>
      </footer>
    </main>
  );
}
