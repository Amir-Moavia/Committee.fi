import { FUJI_EXPLORER_URL } from "../config/network";
import { useTransactions } from "../app/providers";

const STATUS_LABELS = {
  signing: "Wallet",
  pending: "Pending",
  success: "Confirmed",
  error: "Failed",
} as const;

export function TransactionActivity() {
  const { notices } = useTransactions();
  if (notices.length === 0) return null;

  return (
    <section className="panel mt-6" aria-labelledby="activity-title">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">On-chain activity</p>
          <h2 id="activity-title" className="section-title">
            Recent transactions
          </h2>
        </div>
      </div>
      <div className="divide-y divide-slate-100">
        {notices.map((notice) => (
          <div className="flex flex-wrap items-center justify-between gap-3 py-3" key={notice.id}>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className={`status-dot status-${notice.kind}`} />
                <p className="font-semibold text-slate-800">{notice.label}</p>
                <span className={`mini-badge mini-${notice.kind}`}>
                  {STATUS_LABELS[notice.kind]}
                </span>
              </div>
              <p className="mt-1 text-sm text-slate-500">{notice.detail}</p>
            </div>
            {notice.hash && (
              <a
                className="font-mono text-xs font-semibold text-emerald-700 hover:underline"
                href={`${FUJI_EXPLORER_URL}/tx/${notice.hash}`}
                target="_blank"
                rel="noreferrer"
              >
                {notice.hash.slice(0, 10)}… ↗
              </a>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
