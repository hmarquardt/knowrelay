import { initChrome, renderFooter, renderHeader } from "../lib/brand";

export function renderPrivacy(root: HTMLElement): void {
  root.innerHTML = `
    ${renderHeader("/privacy/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">Privacy &amp; Data Handling</p>
          <h1>KnowRelay Privacy Policy</h1>
          <p class="lead">
            Effective January 1, 2027. KnowRelay is operated by Hank Marquardt / Elastic Banana.
            This page explains in plain language what information KnowRelay collects and how it is protected.
          </p>
        </div>
      </section>

      <section class="section">
        <div class="container prose">
          <h2>1. Sign in with Google (Basic Identity Only)</h2>
          <p>
            Public browsing, synchronized video playback, translations, and video-guided practice require
            <strong>no account</strong>. If you choose to sign in to upload videos, save personal libraries,
            sync practice progress, or use interactive coaching, KnowRelay requests only Google’s basic
            OpenID Connect identity scopes:
          </p>
          <ul>
            <li><span class="mono">openid</span> — your stable Google account identifier (<span class="mono">sub</span>), used as your permanent account key so email changes do not lose your data.</li>
            <li><span class="mono">email</span> — displayed for account identification and owner-only support.</li>
            <li><span class="mono">profile</span> — your display name and profile picture shown in the signed-in header.</li>
          </ul>
          <p>
            KnowRelay <strong>never</strong> requests access to Gmail, Google Drive, Google Calendar, Contacts,
            or any other Google service.
          </p>

          <h2>2. Uploaded Videos &amp; Private Libraries</h2>
          <ul>
            <li>Videos you upload through <strong>Add a Video</strong> and their extracted knowledge packages are <strong>private to your account by default</strong>.</li>
            <li>Private drafts, packages, and video streams cannot be accessed by other users or anonymous visitors.</li>
            <li>You may explicitly publish a package to the public Library after confirming creator attribution and license details, or delete your own packages at any time.</li>
            <li>Videos sent for extraction are temporarily transferred to the Gemini Developer API Files endpoint and deleted immediately after processing finishes.</li>
          </ul>

          <h2>3. Camera, Microphone &amp; Live Coaching</h2>
          <ul>
            <li>Browser camera and microphone access are requested <strong>only</strong> after you explicitly opt in and click <em>Start Live Coaching</em>.</li>
            <li>KnowRelay does <strong>not</strong> store raw learner video or audio recordings by default.</li>
            <li>Long-lived Gemini API keys stay strictly on the server; your browser receives only short-lived, interaction-scoped ephemeral tokens.</li>
          </ul>

          <h2>4. Credits, Session Cookies &amp; Analytics</h2>
          <ul>
            <li><strong>Session cookie:</strong> A single HMAC-signed <span class="mono">HttpOnly; SameSite=Lax; Secure</span> cookie keeps you signed in. No third-party ad or cross-site tracking cookies are used.</li>
            <li><strong>Inference accounting:</strong> KnowRelay stores per-account credit limits, usage totals, and token counts in Cloudflare D1 to enforce fair hackathon demo budgets.</li>
            <li><strong>Analytics:</strong> Cookieless CFLab Analytics honors Do Not Track and Global Privacy Control and collects only aggregate page views and standard UTM campaign parameters.</li>
          </ul>

          <h2>5. Support &amp; Account Deletion</h2>
          <p>
            To request deletion of your KnowRelay account, saved progress, or uploaded data, contact
            <strong>Hank Marquardt (Elastic Banana)</strong> via
            <a href="https://github.com/hmarquardt/knowrelay/issues" target="_blank" rel="noopener noreferrer">github.com/hmarquardt/knowrelay</a>.
            You may also delete individual packages directly from your personal library.
          </p>
        </div>
      </section>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/privacy/");
}
