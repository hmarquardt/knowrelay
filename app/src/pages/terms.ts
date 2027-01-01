import { initChrome, renderFooter, renderHeader } from "../lib/brand";

export function renderTerms(root: HTMLElement): void {
  root.innerHTML = `
    ${renderHeader("/terms/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">Terms &amp; Fair Use</p>
          <h1>KnowRelay Terms of Service</h1>
          <p class="lead">
            Effective January 1, 2027. KnowRelay is operated by Hank Marquardt / Elastic Banana as a
            demonstration for the Google DeepMind Gemini New Year Hackathon 2027. By using the site or
            signing in with Google, you agree to these concise terms.
          </p>
        </div>
      </section>

      <section class="section">
        <div class="container prose">
          <h2>1. Hackathon Demonstration &amp; As-Is Service</h2>
          <p>
            KnowRelay is provided <strong>as is</strong> and <strong>as available</strong> for educational
            demonstration and evaluation, without warranties of any kind. Features, availability, API
            limits, or stored demonstration data may change, pause, or be removed at any time without
            prior notice.
          </p>

          <h2>2. AI-Generated Guidance Limitations</h2>
          <ul>
            <li>Extracted knowledge packages, translations, terminology notes, and interactive Gemini Live coaching observations are generated with AI and remain labeled <em>preliminary, unreviewed</em> unless independently verified.</li>
            <li>AI output is <strong>advisory only</strong> — it is not certified instruction, professional advice, or a safety guarantee.</li>
            <li>KnowRelay may miss rapid actions, misinterpret occluded footage, or produce inaccurate suggestions. You are responsible for verifying each step and exercising appropriate physical safety when handling tools, blades, materials, or workspaces.</li>
          </ul>

          <h2>3. User-Uploaded Media Responsibilities</h2>
          <ul>
            <li>Only upload videos you created or have lawful permission or license to process and display.</li>
            <li>Provide accurate creator attribution, source references, and license information, and respect the privacy and consent of anyone appearing in a recording.</li>
            <li>Uploaded videos and drafts remain <strong>private to your account by default</strong>. If you explicitly publish a package to the Public Library, you grant KnowRelay permission to host and display that video and extracted knowledge package under your stated attribution and license.</li>
          </ul>

          <h2>4. Free Inference Credits &amp; Fair-Use Limits</h2>
          <ul>
            <li>Signed-in accounts receive complimentary demonstration AI credits (currently <strong>$1.00 per account</strong>, drawn from a capped shared public demo pool) to try video extraction and interactive coaching.</li>
            <li>Session concurrency and duration limits apply (currently <strong>1 active coaching session per account</strong>, up to <strong>5 minutes per session</strong>).</li>
            <li>Credits have <strong>no cash value</strong>, are non-transferable, and may be adjusted, paused, or exhausted at any time. Public browsing, translations, and video-guided practice remain free without signing in.</li>
          </ul>

          <h2>5. Acceptable Use</h2>
          <p>When using KnowRelay, you agree not to:</p>
          <ul>
            <li>Upload or share unlawful, infringing, harmful, deceptive, or abusive content.</li>
            <li>Impersonate original demonstrators, fabricate quotations, or clone voices using KnowRelay footage or outputs.</li>
            <li>Attempt to bypass authentication, credit accounting, concurrency caps, or rate limits, or run automated scraping or abusive requests against inference endpoints.</li>
          </ul>
          <p>
            Accounts or content that violate these terms may be restricted or removed to protect the
            shared demonstration pool and other users.
          </p>

          <h2>6. Privacy &amp; Contact</h2>
          <p>
            For how KnowRelay handles Google Sign-In, private uploads, cookies, and camera/microphone
            access, see the <a href="/privacy/">Privacy Policy</a>. Questions or takedown requests may
            be sent to <strong>Hank Marquardt (Elastic Banana)</strong> via
            <a href="https://github.com/hmarquardt/knowrelay/issues" target="_blank" rel="noopener noreferrer">github.com/hmarquardt/knowrelay</a>.
          </p>
        </div>
      </section>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/terms/");
}
