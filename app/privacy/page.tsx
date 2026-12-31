import type { Metadata } from "next";
import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";

const DESCRIPTION =
  "What the Startup Finance Toolkit collects, what stays in your browser, and who else handles your data.";

export const metadata: Metadata = {
  title: "Privacy",
  description: DESCRIPTION,
  openGraph: {
    title: "Privacy | Startup Finance Toolkit",
    description: DESCRIPTION,
  },
};

function Out({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-link hover:text-ochre-deep underline underline-offset-[3px]"
    >
      {children}
    </a>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/**
 * Every statement here describes what the code does. Adding a service, a
 * cookie, or anything that sends or saves what a visitor types means
 * rereading this page; lib/__tests__/privacy-notice.test.ts catches some of it.
 */
export default function PrivacyPage() {
  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 container mx-auto px-4 py-12 max-w-2xl">
        <div className="space-y-8 leading-relaxed text-ink-2">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Privacy</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Last updated December 31, 2026
            </p>
          </div>

          <p>
            There are no accounts, and we do not sell your data. The calculators
            run in your browser, so the numbers you type stay on your device
            unless you choose to use an AI feature or email them to us.
          </p>

          <Section title="Saved on your device">
            <p>
              The checklists and the speaker quotation save your entries in your
              browser so you can pick up where you left off. For the quotation,
              that includes any contact details you type. Clearing this
              site&apos;s data in your browser removes them. If you pick an event
              date, we receive that date and the number of sessions to check
              availability.
            </p>
          </Section>

          <Section title="AI features">
            <p>
              When you ask the AI to explain your results or read your event
              description, what you entered is sent through our server to{" "}
              <Out href="https://www.anthropic.com/legal/privacy">Anthropic</Out>,
              which writes the answer. We do not keep a copy. Leave out anything
              confidential.
            </p>
            <p>
              <Out href="https://www.cloudflare.com/turnstile-privacy-policy/">
                Cloudflare Turnstile
              </Out>{" "}
              first checks that you are not a bot, and we then set a cookie that
              lasts an hour so you are not checked every time.
            </p>
          </Section>

          <Section title="Visitor statistics">
            <p>
              We use Google Analytics to see which pages people visit, roughly
              where they are, and what kind of device they use. It sets cookies
              and sends this to Google, but not the numbers you type into the
              tools. See{" "}
              <Out href="https://policies.google.com/technologies/partner-sites">
                how Google uses this data
              </Out>
              . To opt out, block cookies for this site or install{" "}
              <Out href="https://tools.google.com/dlpage/gaoptout">
                Google&apos;s opt-out add-on
              </Out>
              .
            </p>
          </Section>

          <Section title="Server logs and email">
            <p>
              Visits pass through{" "}
              <Out href="https://www.cloudflare.com/privacypolicy/">Cloudflare</Out>
              , which protects the site, to our host,{" "}
              <Out href="https://railway.com/legal/privacy">Railway</Out>. Railway
              keeps short-term logs of each request, including your IP address and
              browser type. If you email us, we use your message and address to
              reply.
            </p>
          </Section>

          <Section title="Your rights">
            <p>
              Under the Philippine Data Privacy Act, you can ask to see, correct,
              or delete personal data we hold about you. Email{" "}
              <a
                href="mailto:hello@startupfinance.tools?subject=[SFT]%20Privacy"
                className="text-link hover:text-ochre-deep underline underline-offset-[3px]"
              >
                hello@startupfinance.tools
              </a>
              .
            </p>
          </Section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
