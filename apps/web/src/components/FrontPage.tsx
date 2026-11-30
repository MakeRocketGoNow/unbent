import type { ReactNode } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { configQuery } from '../queries.js';
import { DEFAULT_META, SITE_NAME, usePageMeta, type PageMeta } from '../page-meta.js';
import { useSession } from '../auth-client.js';
import { useDarkSourceMedia } from '../theme.js';
import { FEATURES, FRONT, HOME, LOGIN, PRICING, SUPPORT, WHY } from '../auth-gate.js';
import { EnexHelp, JoplinHelp, NotionHelp } from './ImportHelp.js';
import { LegalLink } from './LegalLink.js';
import { ProviderIcon } from './provider-icons.js';
import { BASE_STORAGE_GB, FREE_NOTES, FREE_STORAGE_GB, PLAN_PRICE_USD, STORAGE_ADDON_GB, STORAGE_ADDON_PRICE_USD, TRIAL_DAYS } from '@unbent/shared';
import {
  AutofillFeatureIcon,
  DisconnectFeatureIcon,
  ExportFeatureIcon,
  FilingFeatureIcon,
  OfflineFeatureIcon,
  PhoneAppsFeatureIcon,
  PlainFilesFeatureIcon,
  ReadOnlyFeatureIcon,
  ScanInFeatureIcon,
  ScanTextFeatureIcon,
  SearchFilesFeatureIcon,
  SourceFeatureIcon,
} from './icons.js';

/**
 * Where the code is. A constant rather than configuration because this page is only ever
 * shown by the public instance (see `routes/index.tsx`), which is this repository's.
 */
export const SOURCE_URL = 'https://github.com/MakeRocketGoNow/unbent';
/** The two places the page sends a reader who wants the detail behind a claim. */
const ASSISTANTS_DOC_URL = `${SOURCE_URL}/blob/main/docs/assistants.md`;
const FILES_README_URL = `${SOURCE_URL}#your-notes-are-files`;
/**
 * The Android app's store listing. The Worker names the same address in the front page's
 * structured data (`structuredData` in `apps/api/src/lib/front-pages.ts`); change both.
 */
export const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.makerocketgonow.unbent';
/** The X profile, linked from the footer and named in the same structured data. */
const X_URL = 'https://x.com/unbentapp';

/**
 * What the tab, a search result and a link's card say the front page is. Exported for
 * the build, which writes the same into the page's static copy (`prerender.tsx`).
 *
 * The title says what the product is after its name, because the name alone is an
 * English word: a search for it lists two dictionaries around this page, and the bare
 * "Unbent" the whole app uses (`DEFAULT_META`) gave Google nothing to tell them apart
 * by. The name comes first, so a result cut short still starts with it. Not "an Evernote
 * alternative": the story and the comparison say that, to the people searching for it,
 * and the front page is for someone who may never have used Evernote.
 */
export const FRONT_META: PageMeta = {
  ...DEFAULT_META,
  title: `${SITE_NAME}: searchable notes, receipts and scans`,
};

/**
 * unbent.app's front page, for someone who is not signed in.
 *
 * Written for a person arriving from a link with no idea what this is, and who is not a
 * developer: someone with things to keep that belong nowhere. A receipt, a tax form, a
 * gift card's balance, a film a friend named: each is in a different app, in a
 * spreadsheet nobody opens on a phone, or in a photo that will never be found again.
 * Until 2026-11-11 the reader was someone leaving Evernote with years of scans, and the
 * page led with the paperless office. That reader is still answered (the second section
 * is theirs, and the story and the comparisons are where a search for an alternative
 * lands), but paperwork is one kind of thing the app is kept for and not the whole of
 * it, and a page that said only paperwork was describing a filing cabinet to people who
 * would have used it for a good deal more.
 *
 * The order answers their questions as they come up: what this is for, what it looks
 * like, what kinds of thing go in it, whether it will find their paperwork, what it does
 * with AI (both the reader who wants an assistant in it and the one who wants none near
 * their notes), how their notes get in, what they keep if they leave, what else is in
 * it, and what it costs.
 *
 * The words are the buyer's, not the code's. "Markdown", "byte-identical" and the rest
 * are true and are kept, one click away in the README and the docs, where the reader who
 * wants proof goes looking; here a note is "a plain text file, saved exactly as you typed
 * it". The first version of this page led with the Markdown promise, and read as a page
 * for developers (2026-10-17). The one-line description is shared with the README, the
 * page's metadata, the sign-in screen and the Play listing, so the five say one thing.
 *
 * One action, Start your free trial, and it is the only filled control on the page. The
 * header's Sign in is for people who already have an account and is drawn as the link it
 * is. Both go to the sign-in screen today, because an account is created by signing in;
 * when checkout exists (MAK-108) the trial is where it would branch.
 *
 * The prices are the shared constants (`packages/shared/src/plan.ts`), which the Plan page
 * quotes too and which Stripe's catalog is kept in step with (MAK-108): one place to change
 * a number, and this page and the checkout agree.
 *
 * The screenshots are of the demo library `pnpm seed:demo` loads, never of anyone's real
 * notes, which is a rule about this repository and not only about this page. They are WebP
 * in `public/front/`, which keeps them out of the service worker's precache (it takes PNGs,
 * for the app icons): every visit to the app would otherwise download pictures of the app.
 */
export function FrontPage() {
  usePageMeta(FRONT_META);
  return (
    <FrontShell>
      <section className="front-hero front-width">
        {/* Three beats, each kept whole: a line may break between sentences, never inside
            one, so a width that fits two beats shows "Keep everything. Find anything." over
            "Take it all with you." and never "Find" over "anything." */}
        <h1>
          <span className="front-beat">Keep everything.</span>{' '}
          <span className="front-beat">Find anything.</span>{' '}
          <span className="front-beat">Take it all with you.</span>
        </h1>
        {/* What "everything" is, as four things a reader has somewhere and could not lay
            a hand on: two of them paper and two of them not, so neither the person with a
            scanner nor the one with a list in a to-do app reads it as someone else's
            product. The promise that nothing is held hostage left this paragraph for
            room, and is made three times further down. */}
        <p className="front-lead">
          Unbent is a home for the things that don&apos;t have one: the receipt, the tax
          form, the gift card balance, the film a friend told you to watch. It finds them by
          what they say, even a photo of a receipt, and every one is an ordinary file you
          can take with you.
        </p>
        <div className="front-cta">
          {/* An anchor wearing the filled button's shape, which the stylesheet allows for
              exactly this: it goes somewhere (it can be opened in a new tab and copied),
              so it is a link, and it is the one thing this page is for, so it is filled.
              `Button` deliberately renders no anchors; see its header. */}
          <Link to={LOGIN} className="btn btn-primary front-cta-button">
            Start your free trial
          </Link>
          <TrialTerms />
        </div>
      </section>

      <figure className="front-shots front-width">
        <Shot
          name="desktop"
          width={1280}
          height={800}
          alt="Unbent in a desktop browser: notebooks in a sidebar, a list of notes, and a note open beside them."
        />
        <Shot
          name="phone"
          width={390}
          height={844}
          alt="Unbent on a phone: the list of notes."
        />
      </figure>
      {/* Under the two pictures, where someone who wants more of them is looking; the
          features page is the rest of this page's claims, shown. */}
      <p className="front-more front-width">
        <Link to={FEATURES}>See every feature, in pictures</Link>
      </p>

      {/* The first section is the range, shown: the lead named four things with no home,
          and this is where each of them goes. Tables of sample rows and no cards of
          prose, because "a notebook with its own columns" takes a sentence to say and a
          glance to see. */}
      <Section
        title="A notebook for each kind of thing"
        intro="Give a notebook its own columns (a date, an amount, a rating, a choice) and it is a list you can sort, filter and add up, not a pile to dig through. Start with one, and add the next when something else needs a home."
      >
        <div className="front-samples">
          {SAMPLES.map((sample) => (
            <Sample key={sample.name} sample={sample} />
          ))}
        </div>
      </Section>

      {/* The paperless office, named as such, because it is the use the app was first
          built for and one its buyer is searching for. Its three cards are the workflow
          in order: a scan comes in, is filed, is found. There was a fourth, the notebook
          as a spreadsheet, until the section above took its claim and showed it. */}
      <Section
        title="Your paperless office"
        intro="Scan the bills, receipts, manuals and letters once and recycle the paper. Unbent files them, tags them, and finds them by what is written on them."
      >
        <div className="front-grid">
          <Point icon={<ScanInFeatureIcon />} title="Scan it, drop it in">
            Drop a stack of PDFs or photos on the list and each becomes a note with the file
            attached. Install the app and your scanner can send straight to it.
          </Point>
          <Point icon={<AutofillFeatureIcon />} title="One press files a scan">
            Press Auto-fill and an AI reads the scan and fills in its title, its notebook and
            any empty fields: the date, the total, who it was from. You check it instead of
            typing it, and it only runs when you press it.
          </Point>
          <Point icon={<SearchFilesFeatureIcon />} title="Search inside your files">
            Search reaches the text in every PDF you attach, and pictures and scans are read
            too, so a photo of a receipt turns up under the name of the shop.
          </Point>
        </div>
      </Section>

      <Section
        title="Works with your AI assistant. Off until you say so."
        intro={
          <div className="front-intro">
            <p className="muted">
              Unbent is a full MCP server, so Claude, ChatGPT, Cursor or any assistant you
              already use can work in your notes the moment you connect it. Not a toy: it can
              search, read the text of a scanned bill or look at the picture itself, write and
              edit notes, file a batch into a notebook, fill in fields across a hundred
              receipts, and manage notebooks and tags. About thirty tools, under the same
              rules the app has.
            </p>
            <p className="muted">
              And it is yours to switch on. Unbent never sends your notes to a model on its
              own: the one feature that uses AI, Auto-fill, runs only when you press it, and
              your assistant runs on your own account, not ours. Settings › AI assistants shows
              everything you have let in, and disconnecting it ends its access that second.{' '}
              <a href={ASSISTANTS_DOC_URL} rel="noopener noreferrer">
                Connecting an assistant
              </a>
              .
            </p>
          </div>
        }
      >
        <div className="front-grid">
          <Point icon={<ScanTextFeatureIcon />} title="Reads your scans">
            The text inside every PDF, and the picture itself when there is none, so
            &ldquo;what did I pay the plumber in March&rdquo; is a question it can answer.
          </Point>
          <Point icon={<FilingFeatureIcon />} title="Does the filing">
            Imported a thousand receipts into a notebook with new fields? Ask your assistant
            to fill them in. It reads a page of summaries at a time and writes the values,
            and a value you set yourself is never touched.
          </Point>
          <Point icon={<DisconnectFeatureIcon />} title="On a leash">
            Access you grant once and take back in one click. No assistant can delete
            anything for good, and every edit one makes is kept in the note&apos;s history,
            so you can see what it did and put it back.
          </Point>
        </div>
      </Section>

      <Section
        title="Bring what you have"
        intro="Leaving should be easy, and staying should never depend on it being hard: that goes for the app you are leaving, too."
      >
        {/* Four cards, so two by two: three across left "Start empty" alone on a row. */}
        <div className="front-grid front-grid-pairs">
          <Point title="From Evernote" help={<EnexHelp />}>
            Import an .enex export. Each file becomes a notebook, and every note keeps its
            tags, dates and attachments.
          </Point>
          <Point title="From Notion" help={<NotionHelp />}>
            Import a Markdown &amp; CSV export. Each database becomes a notebook, with its
            columns as the notebook&apos;s fields.
          </Point>
          <Point title="From Joplin" help={<JoplinHelp />}>
            Import a JEX export. Every note keeps its notebook, tags, dates and attachments,
            and links between notes still work.
          </Point>
          <Point title="Start empty">
            Nothing to bring? Sign in and write. Notebooks, tags and fields can come later, or
            not at all.
          </Point>
        </div>
      </Section>

      <Section
        title="Yours, not ours"
        intro="Your notes are ordinary files, kept the way you wrote them, and the way out is always open."
      >
        <div className="front-grid">
          <Point icon={<PlainFilesFeatureIcon />} title="Plain files, never rewritten">
            Every note is a plain text file, saved exactly as you typed it. Unbent never
            reformats your writing behind your back.{' '}
            <a href={FILES_README_URL} rel="noopener noreferrer">
              How the files are kept
            </a>
            .
          </Point>
          <Point icon={<ExportFeatureIcon />} title="Export everything, any time">
            Download your whole library as a folder: one folder per note, with its files
            beside it. Open it on any computer with nothing from us installed, or import it
            back into any Unbent.
          </Point>
          <Point icon={<ReadOnlyFeatureIcon />} title="Read-only, not gone">
            If a trial ends or you stop paying, an account of up to {FREE_NOTES} notes stays
            free and a larger one turns read-only. Every note still opens, searches and
            exports, for at least a year. Nothing is held hostage.
          </Point>
        </div>
      </Section>

      <Section title="Also in it">
        <div className="front-grid">
          {/* The Android app is on Google Play and the iOS one is not in the App Store
              yet, so the title says which is which: a visitor who goes looking for the
              iPhone app should not come back empty-handed after reading that it exists.
              Said in the title rather than as a badge beside it: a pill here would be
              the only one on the page, and would look like a control. The store link is
              a plain link like the page's others, not Google's badge, which would be
              the one picture among them. When the iOS app ships, this links its listing
              too. */}
          <Point icon={<PhoneAppsFeatureIcon />} title="On Android, with iOS coming soon">
            The same notes on your phone, and a share sheet that files a page, a photo or a
            stack of scans as a note.{' '}
            <a href={PLAY_URL} rel="noopener noreferrer">
              Get it on Google Play
            </a>
            . Until the iPhone app is out, Unbent works in its browser.
          </Point>
          <Point icon={<OfflineFeatureIcon />} title="Offline, with history">
            Your library lives on each device too, so the app opens with no connection and
            syncs when it is back. Every note keeps what an edit replaced, so you can put it
            back.
          </Point>
          <Point icon={<SourceFeatureIcon />} title="Run it yourself">
            The source is public, and Unbent runs on Cloudflare&apos;s free tier.{' '}
            <a href={SOURCE_URL} rel="noopener noreferrer">
              Read the code
            </a>
            .
          </Point>
        </div>
      </Section>

      <Section title="Pricing">
        <Pricing />
      </Section>
    </FrontShell>
  );
}

/**
 * The header and footer of the public pages, around their content: the front page, the
 * pricing page (`PricingPage`), the story (`WhyPage`), the features page (`FeaturesPage`),
 * the comparisons (`ComparePage`) and support (`SupportPage`). One component so they
 * cannot drift apart, and so each is recognisably the same site.
 *
 * The header's nav is the three pages a visitor deciding whether to try the app goes
 * looking for (Features, Pricing, Why), as links, with the one they are on marked
 * `aria-current`; the comparisons and support stay in the footer, since the first are
 * for a search to land on and the second is for after. A site with the features
 * somewhere a visitor could not find them was the frustration the features page
 * answers, so the nav is on every public page, the front page included.
 *
 * The header's other link is the way back for people who already have an account, drawn
 * as the link it is. On the front page that is always Sign in, since `/` sends anyone
 * signed in to their notes before this renders; the pricing page is shown to signed-in
 * people too, and offering them a sign-in they do not need would be the kind of control
 * that teaches people the page does not know who they are. The route has asked for the
 * session before rendering, so the link does not flip after the page has drawn.
 */
export function FrontShell({ children }: { children: ReactNode }) {
  const config = useQuery(configQuery());
  const legal = config.data?.legal;
  const operator = config.data?.operator;
  const { data: session } = useSession();
  const onFront = useLocation({ select: (l) => l.pathname === FRONT });
  const brand = (
    <>
      <img src="/icons/icon-192.png" alt="" width={28} height={28} />
      Unbent
    </>
  );

  return (
    <div className="front">
      <header className="front-header front-width">
        {/* The brand is a link home on every page but the front page itself, where it
            is already there; a link to the page it is on would be a control that does
            nothing, so it is text there. */}
        {onFront ? (
          <span className="front-brand">{brand}</span>
        ) : (
          <Link to={FRONT} className="front-brand">
            {brand}
          </Link>
        )}
        <nav className="front-nav" aria-label="Unbent">
          <Link to={FEATURES} activeProps={{ 'aria-current': 'page' }}>
            Features
          </Link>
          <Link to={PRICING} activeProps={{ 'aria-current': 'page' }}>
            Pricing
          </Link>
          <Link to={WHY} activeProps={{ 'aria-current': 'page' }}>
            Why
          </Link>
        </nav>
        {session ? (
          <Link to={HOME} className="front-signin">
            Your notes
          </Link>
        ) : (
          <Link to={LOGIN} className="front-signin">
            Sign in
          </Link>
        )}
      </header>

      <main>{children}</main>

      <footer className="front-footer front-width">
        <nav aria-label="About Unbent">
          {/* The story first, since it is about the product and the rest is about the
              operator; a router link, since it is a page of this site. */}
          <Link to={WHY}>Why Unbent</Link>
          {legal && <LegalLink href={legal.privacy}>Privacy</LegalLink>}
          {legal && <LegalLink href={legal.terms}>Terms</LegalLink>}
          {/* A page rather than the mailto: it was, which opened a mail client on anyone
              who only wanted to know how to cancel, and which Stripe's public details
              would not take as a support address. The page carries the address too. */}
          <Link to={SUPPORT}>Support</Link>
          {/* The mark says where the link goes before the word does: these two are the
              footer links that leave for another site. The sign-in screen's marks, so
              there is one GitHub mark in the app. The profile is named by its handle
              rather than "X", which beside the mark would read as a close button. */}
          <a href={SOURCE_URL} rel="noopener noreferrer" className="front-elsewhere">
            <ProviderIcon provider="github" />
            Source
          </a>
          <a href={X_URL} rel="noopener noreferrer" className="front-elsewhere">
            <ProviderIcon provider="x" />
            @unbentapp
          </a>
        </nav>
        {operator && <p className="muted">Unbent is run by {operator.name}.</p>}
      </footer>
    </div>
  );
}

/**
 * The line under every "Start your free trial", on every public page: what the fortnight
 * is, and both things that can follow it.
 *
 * It used to end "Then $60 a year", which was the whole truth before the free plan and
 * half of it after (2026-10-24): a small library never has to pay, and this line, beside
 * the button, is where most people read the price. Someone leaving a fifty-note free tier
 * read it as the same wall two weeks later, and had to find the pricing page to learn
 * otherwise. The features and pricing pages said less still, the days and nothing after.
 *
 * Said here and not on the button or in the headline, deliberately. "Start free" would
 * sell the free plan, and the product is the archive: for the person with thousands of
 * notes "a trial, then $60" is exactly right, and "trial" is also what tells them the
 * fortnight holds all of it. A second, free button would be a choice between two ways
 * of making the same account. The free plan's other limit, its gigabyte, is left to the
 * pricing card, as "Read-only, not gone" leaves it.
 *
 * "Unlimited" and then the price, in that order. The line first ended "or $60 a year for
 * more", and "more" left the reader to work out more of what. "For unlimited" at the end
 * dangles, and reads as unlimited everything when the plan's files have a quota; beside
 * "100 notes" it can only mean notes, and the price is last, where the old line had it.
 * "Unlimited notes" in full says "notes" twice and breaks the line on most phones.
 *
 * Two sentences, each a line of its own at every width: run together they are a line
 * three times the width of the button above them, and they are two thoughts.
 */
export function TrialTerms() {
  return (
    <p className="muted front-terms">
      <span>{TRIAL_DAYS} days of everything, no card needed.</span>{' '}
      <span>
        Then free up to {FREE_NOTES} notes, or unlimited for ${PLAN_PRICE_USD} a year.
      </span>
    </p>
  );
}

/**
 * The free plan, the paid one, its price and what happens when it lapses: the one
 * statement of the offer, which the front page draws under its Pricing heading and the
 * pricing page draws as the page. The merchant of record's review reads the pricing page
 * and a visitor reads the front page, and the two must say the same thing; the numbers
 * are the shared constants, so they also agree with the Plan page and the checkout.
 *
 * Free first and quieter: it is the floor under the plan, not a second product, so its
 * card has no border to compete with the one being sold, and lists what it holds and
 * that every feature comes with it rather than repeating the plan's list. Its Auto-fill
 * is the one feature with a limit of its own, a pool of presses (`AUTOFILL_FREE_PRESSES`),
 * said as that and without the number, which is the instance's to set; "everything
 * else, Auto-fill included" said more than the free plan gives.
 */
export function Pricing() {
  return (
    <div className="front-pricing">
      <div className="front-plan front-plan-free">
        <p className="front-amount">
          <strong>Free</strong>
        </p>
        <ul>
          <li>Up to {FREE_NOTES} notes, counting the trash, in as many notebooks as you like</li>
          <li>{FREE_STORAGE_GB} GB of attachments</li>
          <li>Every feature the plan has, with a set number of Auto-fill presses</li>
        </ul>
        <p className="muted">For a small library, for as long as you like. No card.</p>
      </div>
      <div className="front-plan">
        <p className="front-amount">
          <strong>${PLAN_PRICE_USD}</strong> a year
        </p>
        <ul>
          <li>Unlimited notes</li>
          <li>{BASE_STORAGE_GB} GB of attachments, and {STORAGE_ADDON_GB} GB more for ${STORAGE_ADDON_PRICE_USD} a year</li>
          <li>The web app, the Android app and AI assistants, with an iOS app coming soon</li>
          <li>Auto-fill, which reads a scan and fills in its title, notebook and fields</li>
          <li>Every note&apos;s history, and your library on each device, offline too</li>
          <li>Export everything, as often as you like</li>
        </ul>
        <p className="muted">
          {TRIAL_DAYS} days free, with no card needed to start. Billed yearly, which is $
          {PLAN_PRICE_USD / 12} a month.
        </p>
      </div>
      <div className="front-lapse">
        <h3>If you stop paying</h3>
        <p>
          Nothing is held hostage. When a trial ends or a plan lapses, an account within
          the free plan carries on as a free one. A larger one turns read-only: every note
          still opens, searches and exports, and you can still delete, down to the free
          plan if you like. It is kept that way for at least a year, and you will be
          reminded to export before anything is removed.
        </p>
      </div>
    </div>
  );
}

/**
 * A heading and what it introduces, on the page's one vertical rhythm. An intro is usually
 * one sentence; the assistant section's is two paragraphs with a link, so a node is taken
 * too and drawn as given, inside its own `.front-intro`.
 */
function Section({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="front-section front-width">
      <h2>{title}</h2>
      {typeof intro === 'string' ? <p className="front-intro muted">{intro}</p> : intro}
      {children}
    </section>
  );
}

/**
 * One claim and its paragraph. `help` sits under the paragraph: the import notes, which
 * are a click away rather than spelled out, because most people reading them have not
 * decided yet and only the ones who have need the menus.
 */
function Point({
  title,
  icon,
  help,
  children,
}: {
  title: string;
  icon?: ReactNode;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="front-point">
      {icon && <span className="front-point-icon">{icon}</span>}
      <h3>{title}</h3>
      <p>{children}</p>
      {help}
    </div>
  );
}

/** A sample's cell: its text, or a rating, which is drawn as stars and read out as a number. */
type SampleCell = string | { stars: number };

interface NotebookSample {
  emoji: string;
  name: string;
  /** Three, the first the one a row is known by. */
  columns: [string, string, string];
  /** Which column holds money, and so is set against the right edge. */
  money?: 1 | 2;
  rows: [SampleCell, SampleCell, SampleCell][];
}

/**
 * The notebooks the first section shows: six kinds of thing with no other home, each as
 * the first rows of its table. Paper and lists take turns, so whichever the reader came
 * for is in the first two, and a phone, which shows four of the six (`.front-sample` in
 * the stylesheet), still shows both.
 *
 * Everything in them is invented, and is the demo library's where it has the notebook
 * (`packages/seed/`): the placeholder businesses, titles nobody made, restaurants that
 * are not there. Three columns each and values short enough to sit whole in the
 * narrowest card; a real notebook has as many fields as it likes, and the features page
 * shows one in the app. No date carries a year, so the page does not go stale by
 * standing still.
 *
 * Tables in the page and not pictures of the app's table view: six pictures in two
 * themes would be twelve downloads to say what eighteen rows of text say, and one
 * picture cannot show the range, which is the claim.
 */
const SAMPLES: NotebookSample[] = [
  {
    emoji: '🧾',
    name: 'Receipts',
    columns: ['Vendor', 'Date', 'Amount'],
    money: 2,
    rows: [
      ['Acme Outfitters', 'Mar 3', '$129.00'],
      ['Northwind Coffee', 'Feb 26', '$18.40'],
      ['Contoso Pharmacy', 'Feb 19', '$32.75'],
    ],
  },
  {
    emoji: '🎬',
    name: 'Watch List',
    columns: ['Title', 'Where', 'Status'],
    rows: [
      ['Paper Moons', 'Library', 'Watched'],
      ['Signal Hill', 'Rental', 'To watch'],
      ['Glass Orchard', 'Streaming', 'Watching'],
    ],
  },
  {
    emoji: '💳',
    name: 'Gift Cards',
    columns: ['Card', 'Expires', 'Balance'],
    money: 2,
    rows: [
      ['Tailspin Bikes', 'Jun 30', '$40.00'],
      ['Contoso Books', 'Never', '$25.00'],
      ['Northwind Coffee', 'Dec 31', '$18.50'],
    ],
  },
  {
    emoji: '🍽️',
    name: 'Restaurants',
    columns: ['Restaurant', 'Rating', 'Go again'],
    rows: [
      ['Riverbend Ramen', { stars: 5 }, 'Yes'],
      ['Juniper & Salt', { stars: 3 }, 'Maybe'],
      ['Gravelpine Diner', { stars: 2 }, 'No'],
    ],
  },
  {
    emoji: '📖',
    name: 'Manuals',
    columns: ['Item', 'Brand', 'Warranty'],
    rows: [
      ['Dishwasher', 'Fabrikam', '3 years'],
      ['Road bike', 'Tailspin', 'Lifetime'],
      ['Laptop', 'Contoso', '1 year'],
    ],
  },
  {
    emoji: '📍',
    name: 'Places',
    columns: ['Place', 'Kind', 'Status'],
    rows: [
      ['Cedar Gorge', 'Hike', 'Want to go'],
      ['Tide Museum', 'Museum', 'Visited'],
      ['Saffron Table', 'Dinner', 'Want to go'],
    ],
  },
];

/** The most stars a sample's rating is out of, which is the app's own default scale. */
const SAMPLE_STARS = 5;

/**
 * One sample notebook: its name as the table's caption, so the table is named to a
 * screen reader by what a sighted reader sees over it, and its rows under a header of
 * the fields.
 *
 * A rating is the app's own glyphs (`formatRating` in `format-field.ts`), filled then
 * hollow, said as "3 out of 5": read as text they are "black star" three times over.
 * The emoji is decoration beside a name that already says what the notebook is.
 */
function Sample({ sample }: { sample: NotebookSample }) {
  return (
    <div className="front-sample">
      <table>
        <caption>
          <span className="front-sample-emoji" aria-hidden="true">
            {sample.emoji}
          </span>
          {sample.name}
        </caption>
        <thead>
          <tr>
            {sample.columns.map((column, at) => (
              <th key={column} scope="col" data-align={sample.money === at ? 'end' : undefined}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sample.rows.map((row) => (
            <tr key={String(row[0])}>
              {row.map((cell, at) => (
                <td key={sample.columns[at]} data-align={sample.money === at ? 'end' : undefined}>
                  {typeof cell === 'string' ? (
                    cell
                  ) : (
                    <span role="img" aria-label={`${cell.stars} out of ${SAMPLE_STARS}`}>
                      {'★'.repeat(cell.stars)}
                      {'☆'.repeat(SAMPLE_STARS - cell.stars)}
                    </span>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A screenshot in whichever theme the reader is in, so the page they are reading and the
 * app it shows look like the same product. `<picture>` rather than CSS, so a browser
 * downloads only the one it shows.
 *
 * `width` and `height` are the shot's own proportions, which reserve its box before the
 * file arrives; the stylesheet scales it from there.
 */
function Shot({
  name,
  width,
  height,
  alt,
}: {
  name: string;
  width: number;
  height: number;
  alt: string;
}) {
  const darkMedia = useDarkSourceMedia();
  return (
    <picture className={`front-shot front-shot-${name}`}>
      <source srcSet={`/front/${name}-dark.webp`} media={darkMedia} />
      <img src={`/front/${name}-light.webp`} width={width} height={height} alt={alt} />
    </picture>
  );
}
