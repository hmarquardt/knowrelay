import { fetchAuthState, formatUsd, signInWithGoogleUrl, type PoolStatus } from "../lib/authClient";
import { GOOGLE_G_SVG, initChrome, renderFooter, renderHeader } from "../lib/brand";
import { escapeHtml } from "../lib/format";

interface AdminOverview {
  total_registered_users: number;
  new_registrations_today: number;
  active_users_24h: number;
  total_inference_spend_usd: number;
  reserved_inference_usd: number;
  remaining_global_budget_usd: number;
  active_coaching_sessions: number;
  user_packages_created: number;
  user_packages_private: number;
  user_packages_public: number;
  completed_coaching_sessions: number;
}

interface AdminUserRow {
  google_sub: string;
  email: string;
  name: string;
  is_owner: boolean;
  created_at_ms: number;
  last_login_at_ms: number;
  last_activity_at_ms: number;
  credits: {
    limit_usd: number;
    spent_usd: number;
    reserved_usd: number;
    remaining_usd: number;
  };
  videos_processed: number;
  coaching_sessions: number;
  packages_created: number;
}

interface OpBreakdown {
  count: number;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  estimated_cost_usd: number;
}

interface AdminSummaryPayload {
  pool: PoolStatus;
  overview: AdminOverview;
  billing_basis: {
    estimated_total_usd: number;
    confirmed_total_usd: number | null;
    basis: string;
    note: string;
  };
  users: AdminUserRow[];
  breakdowns: {
    by_operation: {
      video_extraction: OpBreakdown;
      live_coaching: OpBreakdown;
    };
    by_user: Array<{
      google_sub: string;
      name: string;
      email: string;
      count: number;
      video_extraction_usd: number;
      live_coaching_usd: number;
      total_estimated_cost_usd: number;
      total_tokens: number;
    }>;
    by_model: Array<{
      model_id: string;
      count: number;
      input_tokens: number;
      output_tokens: number;
      thinking_tokens: number;
      estimated_cost_usd: number;
    }>;
    by_date: Array<{
      date_utc: string;
      count: number;
      video_extraction_usd: number;
      live_coaching_usd: number;
      total_estimated_cost_usd: number;
    }>;
  };
  active_reservations: Array<{
    reservation_id: string;
    google_sub: string;
    user_name: string;
    user_email: string;
    kind: string;
    model_id: string;
    package_id: string | null;
    reserved_usd: number;
    created_at_ms: number;
    expires_at_ms: number;
  }>;
  recent_ledger: Array<{
    entry_id: string;
    reservation_id: string | null;
    google_sub: string;
    user_name: string;
    user_email: string;
    kind: string;
    model_id: string;
    input_tokens: number;
    output_tokens: number;
    thinking_tokens: number;
    cost_usd: number;
    outcome: string;
    created_at_ms: number;
    note: string | null;
  }>;
}

type SortKey = "last_activity" | "created" | "name" | "spent" | "remaining" | "videos" | "sessions" | "packages";
type BreakdownTab = "operation" | "user" | "model" | "date";

function fmtUsd4(n: number | null | undefined): string {
  const v = typeof n === "number" && Number.isFinite(n) ? n : 0;
  return `$${v.toFixed(4)}`;
}

function fmtDateTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtRelativeRemaining(expiresAtMs: number): string {
  const remS = Math.max(0, Math.round((expiresAtMs - Date.now()) / 1000));
  const m = Math.floor(remS / 60);
  const s = remS % 60;
  return `${m}m ${String(s).padStart(2, "0")}s left`;
}

function kindLabel(kind: string): string {
  if (kind === "ingest") return "Video Extraction";
  if (kind === "live") return "Live Coaching";
  if (kind === "admin_adjust") return "Credit Adjustment";
  return kind;
}

function sortUsers(rows: AdminUserRow[], key: SortKey, dir: "asc" | "desc"): AdminUserRow[] {
  const mult = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    switch (key) {
      case "name":
        return a.name.localeCompare(b.name) * mult;
      case "created":
        return (a.created_at_ms - b.created_at_ms) * mult;
      case "spent":
        return (a.credits.spent_usd - b.credits.spent_usd) * mult;
      case "remaining":
        return (a.credits.remaining_usd - b.credits.remaining_usd) * mult;
      case "videos":
        return (a.videos_processed - b.videos_processed) * mult;
      case "sessions":
        return (a.coaching_sessions - b.coaching_sessions) * mult;
      case "packages":
        return (a.packages_created - b.packages_created) * mult;
      case "last_activity":
      default:
        return (a.last_activity_at_ms - b.last_activity_at_ms) * mult;
    }
  });
}

export async function renderAdmin(root: HTMLElement): Promise<void> {
  root.innerHTML = `
    ${renderHeader("/admin/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">Administrator Console</p>
          <h1>KnowRelay Admin</h1>
          <p class="lead">
            Monitor registered users, conservative inference spending estimates, active coaching sessions,
            and global spending controls. Restricted exclusively to the configured administrator.
          </p>
        </div>
      </section>
      <section class="section-tight">
        <div class="container" id="admin-root">
          <div class="notice" role="status" aria-live="polite">
            <p>Verifying administrator access…</p>
          </div>
        </div>
      </section>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/admin/");

  const host = root.querySelector<HTMLElement>("#admin-root")!;
  const auth = await fetchAuthState();

  if (!auth.authenticated || !auth.user) {
    host.innerHTML = `
      <div class="notice">
        <div class="access-unlocked-row">
          <p><strong>Administrator sign-in required.</strong> Sign in with the configured KnowRelay administrator Google account to view operational metrics and controls.</p>
          ${auth.google_configured ? `<a class="auth-google-btn auth-google-btn-light" href="${escapeHtml(signInWithGoogleUrl("/admin/"))}">${GOOGLE_G_SVG}<span>Sign in with Google</span></a>` : ""}
        </div>
      </div>`;
    return;
  }

  let data: AdminSummaryPayload | null = null;
  let searchQuery = "";
  let sortKey: SortKey = "last_activity";
  let sortDir: "asc" | "desc" = "desc";
  let activeTab: BreakdownTab = "operation";
  let statusMessage = "";
  let statusIsError = false;
  let editingSub: string | null = null;

  async function loadSummary(): Promise<boolean> {
    const res = await fetch("/api/admin/summary", {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (res.status === 401) {
      host.innerHTML = `
        <div class="notice">
          <div class="access-unlocked-row">
            <p><strong>Your session expired.</strong> Sign in again with the configured administrator account.</p>
            <a class="auth-google-btn auth-google-btn-light" href="${escapeHtml(signInWithGoogleUrl("/admin/"))}">${GOOGLE_G_SVG}<span>Sign in with Google</span></a>
          </div>
        </div>`;
      return false;
    }
    if (res.status === 403) {
      host.innerHTML = `
        <div class="notice notice-danger">
          <p><strong>Administrator access required.</strong> Your signed-in account (${escapeHtml(auth.user?.email || "")}) is not authorized to view KnowRelay administrative data or controls.</p>
          <p class="mt-sm"><a href="/">Return to KnowRelay Home</a></p>
        </div>`;
      return false;
    }
    if (!res.ok) {
      host.innerHTML = `
        <div class="notice notice-danger">
          <p>Could not load administrative summary (HTTP ${res.status}).</p>
        </div>`;
      return false;
    }
    data = (await res.json()) as AdminSummaryPayload;
    return true;
  }

  function renderBreakdownTable(d: AdminSummaryPayload): string {
    if (activeTab === "operation") {
      const ex = d.breakdowns.by_operation.video_extraction;
      const lv = d.breakdowns.by_operation.live_coaching;
      return `
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Operation</th><th>Entries</th><th>Input Tokens</th><th>Output Tokens</th><th>Thinking Tokens</th><th>Est. Cost</th></tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Video Extraction</strong></td>
                <td>${ex.count}</td>
                <td class="mono">${ex.input_tokens.toLocaleString()}</td>
                <td class="mono">${ex.output_tokens.toLocaleString()}</td>
                <td class="mono">${ex.thinking_tokens.toLocaleString()}</td>
                <td class="mono"><strong>${fmtUsd4(ex.estimated_cost_usd)}</strong></td>
              </tr>
              <tr>
                <td><strong>Live Coaching</strong></td>
                <td>${lv.count}</td>
                <td class="mono">${lv.input_tokens.toLocaleString()}</td>
                <td class="mono">${lv.output_tokens.toLocaleString()}</td>
                <td class="mono">${lv.thinking_tokens.toLocaleString()}</td>
                <td class="mono"><strong>${fmtUsd4(lv.estimated_cost_usd)}</strong></td>
              </tr>
            </tbody>
          </table>
        </div>`;
    }
    if (activeTab === "user") {
      if (d.breakdowns.by_user.length === 0) {
        return `<p class="muted">No paid inference usage recorded yet.</p>`;
      }
      return `
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>User</th><th>Entries</th><th>Total Tokens</th><th>Extraction (Est.)</th><th>Coaching (Est.)</th><th>Total (Est.)</th></tr>
            </thead>
            <tbody>
              ${d.breakdowns.by_user
                .map(
                  (u) => `
                  <tr>
                    <td><strong>${escapeHtml(u.name)}</strong><br /><span class="muted">${escapeHtml(u.email)}</span></td>
                    <td>${u.count}</td>
                    <td class="mono">${u.total_tokens.toLocaleString()}</td>
                    <td class="mono">${fmtUsd4(u.video_extraction_usd)}</td>
                    <td class="mono">${fmtUsd4(u.live_coaching_usd)}</td>
                    <td class="mono"><strong>${fmtUsd4(u.total_estimated_cost_usd)}</strong></td>
                  </tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </div>`;
    }
    if (activeTab === "model") {
      if (d.breakdowns.by_model.length === 0) {
        return `<p class="muted">No model usage recorded yet.</p>`;
      }
      return `
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Model</th><th>Entries</th><th>Input Tokens</th><th>Output Tokens</th><th>Thinking Tokens</th><th>Est. Cost</th></tr>
            </thead>
            <tbody>
              ${d.breakdowns.by_model
                .map(
                  (m) => `
                  <tr>
                    <td class="mono"><strong>${escapeHtml(m.model_id)}</strong></td>
                    <td>${m.count}</td>
                    <td class="mono">${m.input_tokens.toLocaleString()}</td>
                    <td class="mono">${m.output_tokens.toLocaleString()}</td>
                    <td class="mono">${m.thinking_tokens.toLocaleString()}</td>
                    <td class="mono"><strong>${fmtUsd4(m.estimated_cost_usd)}</strong></td>
                  </tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </div>`;
    }
    if (d.breakdowns.by_date.length === 0) {
      return `<p class="muted">No dated inference entries recorded yet.</p>`;
    }
    return `
      <div class="data-table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>UTC Date</th><th>Entries</th><th>Extraction (Est.)</th><th>Coaching (Est.)</th><th>Total (Est.)</th></tr>
          </thead>
          <tbody>
            ${d.breakdowns.by_date
              .map(
                (r) => `
                <tr>
                  <td class="mono"><strong>${escapeHtml(r.date_utc)}</strong></td>
                  <td>${r.count}</td>
                  <td class="mono">${fmtUsd4(r.video_extraction_usd)}</td>
                  <td class="mono">${fmtUsd4(r.live_coaching_usd)}</td>
                  <td class="mono"><strong>${fmtUsd4(r.total_estimated_cost_usd)}</strong></td>
                </tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>`;
  }

  function renderDashboard(): void {
    if (!data) return;
    const d = data;
    const paused = Boolean(d.pool.inference_paused);
    const q = searchQuery.trim().toLowerCase();
    const filteredUsers = sortUsers(
      d.users.filter(
        (u) =>
          !q ||
          u.name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q),
      ),
      sortKey,
      sortDir,
    );

    host.innerHTML = `
      <div class="admin-toolbar">
        <div class="tag-row">
          <span class="tag ${paused ? "tag-danger" : "tag-independently_verified_fact"}">
            ${paused ? "Paid Inference: Paused" : "Paid Inference: Active"}
          </span>
          <span class="tag tag-neutral">Admin: ${escapeHtml(auth.user?.email || "")}</span>
        </div>
        <div class="act-actions">
          <button type="button" class="btn btn-sm" id="admin-refresh-btn">Refresh</button>
          <button type="button" class="btn btn-sm ${paused ? "btn-primary" : "btn-danger-outline"}" id="admin-pause-toggle-btn">
            ${paused ? "Resume Paid Inference" : "Pause Paid Inference"}
          </button>
        </div>
      </div>

      ${
        statusMessage
          ? `<div class="notice ${statusIsError ? "notice-danger" : "notice-success"}" role="status" aria-live="polite"><p>${escapeHtml(statusMessage)}</p></div>`
          : ""
      }

      <section aria-labelledby="admin-overview-heading" class="mb-lg">
        <div class="section-head-row">
          <div>
            <p class="eyebrow">Snapshot</p>
            <h2 id="admin-overview-heading">Overview</h2>
          </div>
          <p class="muted">Updated ${escapeHtml(new Date().toLocaleTimeString())}</p>
        </div>
        <div class="admin-kpi-grid">
          <div class="admin-kpi-card">
            <span class="admin-kpi-label">Registered Users</span>
            <strong class="admin-kpi-value">${d.overview.total_registered_users}</strong>
            <span class="muted">Excludes system CLI account</span>
          </div>
          <div class="admin-kpi-card">
            <span class="admin-kpi-label">New Today (UTC)</span>
            <strong class="admin-kpi-value">${d.overview.new_registrations_today}</strong>
            <span class="muted">Since 00:00 UTC</span>
          </div>
          <div class="admin-kpi-card">
            <span class="admin-kpi-label">Active Users (24h)</span>
            <strong class="admin-kpi-value">${d.overview.active_users_24h}</strong>
            <span class="muted">Login, upload, coaching, or progress</span>
          </div>
          <div class="admin-kpi-card">
            <span class="admin-kpi-label">Total Spend (Est.)</span>
            <strong class="admin-kpi-value">${fmtUsd4(d.overview.total_inference_spend_usd)}</strong>
            <span class="muted">Reserved: ${fmtUsd4(d.overview.reserved_inference_usd)}</span>
          </div>
          <div class="admin-kpi-card">
            <span class="admin-kpi-label">Remaining Pool</span>
            <strong class="admin-kpi-value">${formatUsd(d.overview.remaining_global_budget_usd)}</strong>
            <span class="muted">of ${formatUsd(d.pool.pool_limit_usd)} ceiling</span>
          </div>
          <div class="admin-kpi-card">
            <span class="admin-kpi-label">Active Coaching</span>
            <strong class="admin-kpi-value">${d.overview.active_coaching_sessions} / ${d.pool.max_global_concurrent_live}</strong>
            <span class="muted">Max ${d.pool.max_user_concurrent_live} per user</span>
          </div>
          <div class="admin-kpi-card">
            <span class="admin-kpi-label">User Packages</span>
            <strong class="admin-kpi-value">${d.overview.user_packages_created}</strong>
            <span class="muted">${d.overview.user_packages_private} private · ${d.overview.user_packages_public} public</span>
          </div>
          <div class="admin-kpi-card">
            <span class="admin-kpi-label">Completed Coaching</span>
            <strong class="admin-kpi-value">${d.overview.completed_coaching_sessions}</strong>
            <span class="muted">Settled or auto-expired</span>
          </div>
        </div>
      </section>

      <div class="admin-two-col mb-lg">
        <section class="pkg-card" aria-labelledby="admin-controls-heading">
          <p class="eyebrow">Global Controls</p>
          <h2 id="admin-controls-heading">Budget &amp; Session Limits</h2>
          <form id="admin-pool-form" class="admin-controls-form">
            <div class="create-grid-2">
              <div class="live-field">
                <label for="pool-limit-input">Global ceiling (USD)</label>
                <input id="pool-limit-input" type="number" step="0.01" min="0" value="${d.pool.pool_limit_usd.toFixed(2)}" required />
              </div>
              <div class="live-field">
                <label for="default-credit-input">Default new-user credit (USD)</label>
                <input id="default-credit-input" type="number" step="0.01" min="0" value="${d.pool.default_user_credit_usd.toFixed(2)}" required />
              </div>
              <div class="live-field">
                <label for="max-global-input">Max global coaching slots</label>
                <input id="max-global-input" type="number" step="1" min="1" max="250" value="${d.pool.max_global_concurrent_live}" required />
              </div>
              <div class="live-field">
                <label for="max-user-input">Max per-user coaching slots</label>
                <input id="max-user-input" type="number" step="1" min="1" max="10" value="${d.pool.max_user_concurrent_live}" required />
              </div>
            </div>
            <div class="live-field">
              <label for="session-dur-input">Coaching session duration (seconds, 30–900)</label>
              <input id="session-dur-input" type="number" step="15" min="30" max="900" value="${d.pool.live_session_duration_s}" required />
            </div>
            <label class="check-label">
              <input id="inference-paused-check" type="checkbox"${paused ? " checked" : ""} />
              <span>Temporarily pause paid AI inference (public browsing and video-guided practice stay open)</span>
            </label>
            <div class="act-actions">
              <button type="submit" class="btn btn-primary">Save Global Controls</button>
            </div>
          </form>
        </section>

        <section class="pkg-card" aria-labelledby="admin-active-heading">
          <p class="eyebrow">Live Operations</p>
          <h2 id="admin-active-heading">Active Coaching Sessions (${d.active_reservations.length})</h2>
          ${
            d.active_reservations.length === 0
              ? `<p class="muted">No active paid coaching or extraction reservations right now.</p>`
              : `<div class="data-table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr><th>User</th><th>Type / Model</th><th>Status</th><th>Action</th></tr>
                    </thead>
                    <tbody>
                      ${d.active_reservations
                        .map(
                          (r) => `
                          <tr>
                            <td><strong>${escapeHtml(r.user_name)}</strong><br /><span class="muted">${escapeHtml(r.user_email)}</span></td>
                            <td>
                              ${escapeHtml(kindLabel(r.kind))}<br />
                              <span class="mono muted">${escapeHtml(r.model_id)}</span>
                            </td>
                            <td>
                              ${escapeHtml(fmtRelativeRemaining(r.expires_at_ms))}<br />
                              <span class="mono muted">Resv ${fmtUsd4(r.reserved_usd)}</span>
                            </td>
                            <td>
                              ${
                                r.kind === "live"
                                  ? `<button type="button" class="btn btn-sm btn-danger-outline" data-terminate-session="${escapeHtml(r.reservation_id)}">Terminate</button>`
                                  : `<span class="tag tag-neutral">In flight</span>`
                              }
                            </td>
                          </tr>`,
                        )
                        .join("")}
                    </tbody>
                  </table>
                </div>`
          }
          <p class="muted mt-sm">Private video contents, camera streams, session tokens, and API credentials are never exposed in this console.</p>
        </section>
      </div>

      <section aria-labelledby="admin-users-heading" class="mb-lg">
        <div class="section-head-row">
          <div>
            <p class="eyebrow">Accounts &amp; Credits</p>
            <h2 id="admin-users-heading">User Management (${filteredUsers.length})</h2>
          </div>
          <div class="admin-filter-row">
            <label for="admin-user-search" class="sr-only">Search users by name or email</label>
            <input type="text" id="admin-user-search" placeholder="Search name or email…" value="${escapeHtml(searchQuery)}" />
            <label for="admin-user-sort" class="sr-only">Sort users by</label>
            <select id="admin-user-sort">
              <option value="last_activity"${sortKey === "last_activity" ? " selected" : ""}>Last activity</option>
              <option value="created"${sortKey === "created" ? " selected" : ""}>Registration date</option>
              <option value="name"${sortKey === "name" ? " selected" : ""}>Name</option>
              <option value="spent"${sortKey === "spent" ? " selected" : ""}>Credits consumed</option>
              <option value="remaining"${sortKey === "remaining" ? " selected" : ""}>Credits remaining</option>
              <option value="videos"${sortKey === "videos" ? " selected" : ""}>Videos processed</option>
              <option value="sessions"${sortKey === "sessions" ? " selected" : ""}>Coaching sessions</option>
              <option value="packages"${sortKey === "packages" ? " selected" : ""}>Packages created</option>
            </select>
            <button type="button" class="btn btn-sm" id="admin-sort-dir-btn" aria-label="Toggle sort direction">
              ${sortDir === "desc" ? "↓ Desc" : "↑ Asc"}
            </button>
          </div>
        </div>
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Registered</th>
                <th>Last Activity</th>
                <th>Allocated / Used / Resv / Left</th>
                <th>Videos</th>
                <th>Sessions</th>
                <th>Packages</th>
                <th>Balance</th>
              </tr>
            </thead>
            <tbody>
              ${
                filteredUsers.length === 0
                  ? `<tr><td colspan="8" class="muted">No matching users found.</td></tr>`
                  : filteredUsers
                      .map((u) => {
                        const isEditing = editingSub === u.google_sub;
                        return `
                          <tr>
                            <td>
                              <strong>${escapeHtml(u.name)}</strong>
                              ${u.is_owner ? ` <span class="tag tag-observed_action">Admin</span>` : ""}
                              <br /><span class="muted">${escapeHtml(u.email)}</span>
                            </td>
                            <td>${escapeHtml(fmtDateTime(u.created_at_ms))}</td>
                            <td>${escapeHtml(fmtDateTime(u.last_activity_at_ms))}</td>
                            <td class="mono">
                              ${formatUsd(u.credits.limit_usd)} / ${fmtUsd4(u.credits.spent_usd)} / ${fmtUsd4(u.credits.reserved_usd)} / <strong>${fmtUsd4(u.credits.remaining_usd)}</strong>
                            </td>
                            <td>${u.videos_processed}</td>
                            <td>${u.coaching_sessions}</td>
                            <td>${u.packages_created}</td>
                            <td>
                              <button type="button" class="btn btn-sm" data-toggle-adjust="${escapeHtml(u.google_sub)}">
                                ${isEditing ? "Cancel" : "Adjust"}
                              </button>
                            </td>
                          </tr>
                          ${
                            isEditing
                              ? `<tr class="admin-edit-row">
                                  <td colspan="8">
                                    <form class="admin-inline-form" data-adjust-form="${escapeHtml(u.google_sub)}">
                                      <strong>Adjust balance for ${escapeHtml(u.name)} (${escapeHtml(u.email)})</strong>
                                      <select name="mode" aria-label="Adjustment mode">
                                        <option value="add">Add credit (+USD)</option>
                                        <option value="set">Set total limit (USD)</option>
                                      </select>
                                      <input name="amount" type="number" step="0.01" value="1.00" required aria-label="Dollar amount" />
                                      <input name="note" type="text" maxlength="120" placeholder="Optional reason note" value="admin_dashboard_adjustment" aria-label="Reason note" />
                                      <button type="submit" class="btn btn-primary btn-sm">Apply</button>
                                    </form>
                                  </td>
                                </tr>`
                              : ""
                          }`;
                      })
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="admin-monitoring-heading" class="mb-lg">
        <div class="section-head-row">
          <div>
            <p class="eyebrow">Cost &amp; Usage Monitoring</p>
            <h2 id="admin-monitoring-heading">Inference Breakdown</h2>
          </div>
        </div>
        <div class="notice">
          <p>
            <strong>Estimated vs. confirmed billing:</strong> Platform total shown here is
            <strong>${fmtUsd4(d.billing_basis.estimated_total_usd)} estimated</strong> (confirmed Gemini API billing: <em>not connected — check Google Cloud / AI Studio billing</em>).
            ${escapeHtml(d.billing_basis.note)}
          </p>
        </div>
        <div class="admin-tab-bar" role="tablist" aria-label="Inference breakdown view">
          <button type="button" class="filter-btn${activeTab === "operation" ? " is-active" : ""}" data-tab="operation" role="tab" aria-selected="${activeTab === "operation"}">By Operation</button>
          <button type="button" class="filter-btn${activeTab === "user" ? " is-active" : ""}" data-tab="user" role="tab" aria-selected="${activeTab === "user"}">By User</button>
          <button type="button" class="filter-btn${activeTab === "model" ? " is-active" : ""}" data-tab="model" role="tab" aria-selected="${activeTab === "model"}">By Model</button>
          <button type="button" class="filter-btn${activeTab === "date" ? " is-active" : ""}" data-tab="date" role="tab" aria-selected="${activeTab === "date"}">By Date</button>
        </div>
        ${renderBreakdownTable(d)}
      </section>

      <section aria-labelledby="admin-ledger-heading">
        <p class="eyebrow">Audit Trail</p>
        <h2 id="admin-ledger-heading">Recent Inference Activity Log (${d.recent_ledger.length})</h2>
        ${
          d.recent_ledger.length === 0
            ? `<p class="muted">No inference activity or balance adjustments logged yet.</p>`
            : `<div class="data-table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>User</th>
                      <th>Operation</th>
                      <th>Model</th>
                      <th>Tokens (in / out / think)</th>
                      <th>Est. Cost</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${d.recent_ledger
                      .map(
                        (l) => `
                        <tr>
                          <td>${escapeHtml(fmtDateTime(l.created_at_ms))}</td>
                          <td><strong>${escapeHtml(l.user_name)}</strong><br /><span class="muted">${escapeHtml(l.user_email)}</span></td>
                          <td>${escapeHtml(kindLabel(l.kind))}</td>
                          <td class="mono">${escapeHtml(l.model_id)}</td>
                          <td class="mono">${l.input_tokens.toLocaleString()} / ${l.output_tokens.toLocaleString()} / ${l.thinking_tokens.toLocaleString()}</td>
                          <td class="mono">${fmtUsd4(l.cost_usd)}</td>
                          <td>
                            <span class="tag ${l.outcome === "settled" || l.outcome === "adjusted" ? "tag-observed_action" : l.outcome === "expired" ? "tag-warning" : "tag-neutral"}">${escapeHtml(l.outcome)}</span>
                            ${l.note ? `<br /><span class="muted">${escapeHtml(l.note)}</span>` : ""}
                          </td>
                        </tr>`,
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
        }
      </section>
    `;

    // Wire actions
    host.querySelector("#admin-refresh-btn")?.addEventListener("click", async () => {
      statusMessage = "";
      if (await loadSummary()) renderDashboard();
    });

    host.querySelector("#admin-pause-toggle-btn")?.addEventListener("click", async () => {
      const nextPaused = !paused;
      const res = await fetch("/api/admin/pool", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-KnowRelay-CSRF": "1" },
        body: JSON.stringify({ inference_paused: nextPaused }),
      });
      if (!res.ok) {
        statusIsError = true;
        statusMessage = `Failed to update pause state (HTTP ${res.status}).`;
      } else {
        statusIsError = false;
        statusMessage = nextPaused
          ? "Paid AI inference paused. Public browsing and video-guided practice remain available."
          : "Paid AI inference resumed.";
      }
      if (await loadSummary()) renderDashboard();
    });

    host.querySelector<HTMLFormElement>("#admin-pool-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const poolLimit = Number(host.querySelector<HTMLInputElement>("#pool-limit-input")!.value);
      const defaultCred = Number(host.querySelector<HTMLInputElement>("#default-credit-input")!.value);
      const maxGlobal = Number(host.querySelector<HTMLInputElement>("#max-global-input")!.value);
      const maxUser = Number(host.querySelector<HTMLInputElement>("#max-user-input")!.value);
      const durS = Number(host.querySelector<HTMLInputElement>("#session-dur-input")!.value);
      const nextPaused = host.querySelector<HTMLInputElement>("#inference-paused-check")!.checked;

      const res = await fetch("/api/admin/pool", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-KnowRelay-CSRF": "1" },
        body: JSON.stringify({
          pool_limit_usd: poolLimit,
          default_user_credit_usd: defaultCred,
          max_global_concurrent_live: maxGlobal,
          max_user_concurrent_live: maxUser,
          live_session_duration_s: durS,
          inference_paused: nextPaused,
        }),
      });
      if (!res.ok) {
        statusIsError = true;
        statusMessage = `Could not save global controls (HTTP ${res.status}).`;
      } else {
        statusIsError = false;
        statusMessage = "Global controls updated.";
      }
      if (await loadSummary()) renderDashboard();
    });

    host.querySelectorAll<HTMLButtonElement>("button[data-terminate-session]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const sid = btn.dataset.terminateSession || "";
        if (!window.confirm(`Terminate active coaching session ${sid}?`)) return;
        btn.disabled = true;
        const res = await fetch(`/api/admin/sessions/${encodeURIComponent(sid)}/terminate`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "X-KnowRelay-CSRF": "1" },
        });
        if (!res.ok) {
          statusIsError = true;
          statusMessage = `Could not terminate session ${sid} (HTTP ${res.status}).`;
        } else {
          statusIsError = false;
          statusMessage = `Session ${sid} terminated and settled.`;
        }
        if (await loadSummary()) renderDashboard();
      });
    });

    const searchInput = host.querySelector<HTMLInputElement>("#admin-user-search");
    searchInput?.addEventListener("input", () => {
      const pos = searchInput.selectionStart ?? searchInput.value.length;
      searchQuery = searchInput.value;
      renderDashboard();
      const restored = host.querySelector<HTMLInputElement>("#admin-user-search");
      if (restored) {
        restored.focus();
        restored.setSelectionRange(pos, pos);
      }
    });

    host.querySelector<HTMLSelectElement>("#admin-user-sort")?.addEventListener("change", (e) => {
      sortKey = (e.target as HTMLSelectElement).value as SortKey;
      renderDashboard();
    });

    host.querySelector("#admin-sort-dir-btn")?.addEventListener("click", () => {
      sortDir = sortDir === "desc" ? "asc" : "desc";
      renderDashboard();
    });

    host.querySelectorAll<HTMLButtonElement>("button[data-toggle-adjust]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sub = btn.dataset.toggleAdjust || "";
        editingSub = editingSub === sub ? null : sub;
        renderDashboard();
      });
    });

    host.querySelectorAll<HTMLFormElement>("form[data-adjust-form]").forEach((form) => {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const sub = form.dataset.adjustForm || "";
        const fd = new FormData(form);
        const mode = String(fd.get("mode") || "add");
        const amount = Number(fd.get("amount"));
        const note = String(fd.get("note") || "admin_dashboard_adjustment").trim();
        if (!Number.isFinite(amount)) {
          statusIsError = true;
          statusMessage = "Enter a valid dollar amount.";
          renderDashboard();
          return;
        }
        const payload: Record<string, unknown> = { note };
        if (mode === "set") payload.set_credit_limit_usd = Math.max(0, amount);
        else payload.add_credit_usd = amount;

        const res = await fetch(`/api/admin/users/${encodeURIComponent(sub)}/credit`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-KnowRelay-CSRF": "1" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          statusIsError = true;
          statusMessage = `Failed to adjust balance (HTTP ${res.status}).`;
        } else {
          statusIsError = false;
          statusMessage = "User balance updated and recorded in audit log.";
          editingSub = null;
        }
        if (await loadSummary()) renderDashboard();
      });
    });

    host.querySelectorAll<HTMLButtonElement>("button[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = (btn.dataset.tab as BreakdownTab) || "operation";
        renderDashboard();
      });
    });
  }

  if (await loadSummary()) {
    renderDashboard();
  }
}
