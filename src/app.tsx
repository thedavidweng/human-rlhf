import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Eye } from "./components/eye";
import { PersonnelFile, Split } from "./components/file";
import { NoticeDialog } from "./components/notice";
import { SkinBanner, UnlockCard } from "./components/skin";
import { TitleScreen } from "./components/title";
import { memeVideo } from "./data/memes";
import { MUSIC } from "./data/music";
import { QUESTIONS_BY_SET } from "./data/questions";
import { SETS, type QuestionSet } from "./data/sets";
import { I18N } from "./lib/i18n";
import { drawRound, summarize, type RoundItem } from "./lib/round";
import { loadDisplayFont, readActive, readUnlocked, save, skinEarned, type Skin } from "./lib/skins";
import { playChime, playKey, readSoundPreference, setSound, setTrack, startMusic } from "./lib/sound";
import type { Answer, Language, SideKey, Translation } from "./types/benchmark";

const LANG_KEY = "human-rlhf:lang";
const ALL_SKINS: Skin[] = ["red", "freedom"];

export function initialLanguage(): Language {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch {
    // Storage blocked: fall through to the browser language.
  }
  return navigator.languages.some((l) => l.toLowerCase().startsWith("zh")) ? "zh" : "en";
}

/** Swap screens inside a view transition when the browser has them and the user hasn't asked for less motion. */
function transition(update: () => void) {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return update();
  document.startViewTransition(async () => {
    update();
    // Preact renders in a microtask queued by the state change; this one runs after it. A timer would
    // also work but gets throttled in background tabs, which makes the transition time out.
    await new Promise<void>((resolve) => queueMicrotask(resolve));
  });
}

/** The playable set named in the URL hash; none means the title screen. */
function setFromHash() {
  return SETS.find((s) => `#${s.id}` === location.hash);
}

export interface ChineseText {
  translations: Record<string, Translation>;
  translator: string;
}

export async function loadChinese(): Promise<ChineseText> {
  const m = await import("./data/zh");
  return { translations: m.TRANSLATIONS, translator: m.TRANSLATOR };
}

/** `preloaded` is the Chinese text already fetched before the first render, so Chinese readers never see English flash first. */
export function App({ lang: firstLang, preloaded }: { lang: Language; preloaded: ChineseText | null }) {
  const initialSet = setFromHash();
  const [lang, setLang] = useState(firstLang);
  const [set, setSet] = useState(initialSet);
  const [zh, setZh] = useState<ChineseText | null>(preloaded);
  const [original, setOriginal] = useState(false);
  const [sound, setSoundState] = useState(readSoundPreference);
  const [round, setRound] = useState<RoundItem[]>(() => (initialSet ? drawRound(QUESTIONS_BY_SET[initialSet.id]) : []));
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [picked, setPicked] = useState<SideKey | null>(null);
  const [unlocked, setUnlocked] = useState(readUnlocked);
  const [skin, setSkin] = useState<Skin>(() => readActive(readUnlocked()));
  const [justUnlocked, setJustUnlocked] = useState<Exclude<Skin, "default"> | null>(null);
  const about = useRef<HTMLDialogElement>(null);
  const t = I18N[lang];
  const track = MUSIC[skin];

  const index = picked ? answers.length - 1 : answers.length;
  const current: RoundItem | undefined = round[index];
  const finished = Boolean(set && !current);
  const summary = useMemo(() => (set ? summarize(set, answers) : null), [set, answers]);

  useEffect(() => {
    document.documentElement.lang = t.htmlLang;
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // Not persisted; harmless.
    }
    if (lang === "zh" && !zh) {
      loadChinese().then(setZh);
    }
  }, [lang]);

  useEffect(() => {
    if (skin === "default") delete document.documentElement.dataset.skin;
    else {
      document.documentElement.dataset.skin = skin;
      loadDisplayFont();
    }
    setTrack(MUSIC[skin]);
    save(unlocked, skin);
  }, [skin, unlocked]);

  // Finishing a round mostly on one side unlocks that side's theme, and puts it on.
  useEffect(() => {
    if (!finished || !summary) return;
    const earned = skinEarned(summary);
    if (!earned || unlocked.includes(earned)) return;
    setUnlocked([...unlocked, earned]);
    setJustUnlocked(earned);
    transition(() => setSkin(earned));
  }, [finished, summary]);

  const changeSkin = (next: Skin) => transition(() => setSkin(next));

  // The hash is the route, so the back button returns to the title screen and a set can be linked directly.
  useEffect(() => {
    const onHash = () => {
      const nextSet = setFromHash();
      transition(() => {
        setSet(nextSet);
        if (nextSet) {
          setRound(drawRound(QUESTIONS_BY_SET[nextSet.id]));
          setAnswers([]);
          setPicked(null);
          setJustUnlocked(null);
        }
      });
      scrollTo({ top: 0 });
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const start = (s: QuestionSet) => {
    playKey();
    startMusic();
    location.hash = s.id;
  };

  const pick = (side: SideKey) => {
    if (picked || !current) return;
    playKey();
    startMusic();
    setAnswers((prev) => [...prev, { question: current.question, side }]);
    setPicked(side);
  };

  // One listener for the page's lifetime, reading the latest state through a ref. Re-registering it
  // after each render would leave a gap while a view transition holds the next frame.
  const onKey = useRef<(e: KeyboardEvent) => void>(undefined);
  onKey.current = (e) => {
    if (!set) {
      if (e.key === "Enter" && !(e.target instanceof HTMLElement && e.target.closest("button, a, dialog"))) start(SETS[0]);
      return;
    }
    if (picked || finished || e.metaKey || e.ctrlKey || e.altKey || document.querySelector("dialog[open]")) return;
    if (e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]")) return;
    const slot = ({ a: 0, "1": 0, arrowleft: 0, b: 1, "2": 1, arrowright: 1 } as const)[e.key.toLowerCase()];
    if (slot === undefined) return;
    e.preventDefault();
    pick(current.order[slot]);
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey.current?.(e);
    addEventListener("keydown", handler);
    return () => removeEventListener("keydown", handler);
  }, []);

  const next = () => {
    const last = answers.length === round.length;
    transition(() => setPicked(null));
    if (last) playChime();
  };

  const retake = () => {
    if (!set) return;
    transition(() => {
      setRound(drawRound(QUESTIONS_BY_SET[set.id]));
      setAnswers([]);
      setPicked(null);
      setJustUnlocked(null);
    });
    scrollTo({ top: 0, behavior: "smooth" });
  };

  const toggleSound = () => {
    setSound(!sound);
    setSoundState(!sound);
  };

  return (
    <>
      {/* The masthead and the current question share exactly one screen, so a screenshot catches all of it. */}
      <div class="screen" data-fit={(set && !finished) || undefined}>
        <header class="masthead">
          <a class="brand" href="./" aria-label={t.brand}>
            <Eye />
            {set && <span class="brand-name">{t.brand}</span>}
          </a>
          <nav class="tools">
            <button class="link" onClick={() => about.current?.showModal()}>
              {t.about}
            </button>
            {unlocked.length > 0 && <Swatches skins={["default", ...unlocked]} active={skin} lang={lang} onPick={changeSkin} />}
            <button class="link icon" aria-label={t.sound(sound)} title={t.sound(sound)} onClick={toggleSound}>
              <SpeakerIcon on={sound} />
            </button>
            <button class="link" lang={lang === "zh" ? "en" : "zh"} aria-label={t.switchLanguageLabel} onClick={() => setLang(lang === "zh" ? "en" : "zh")}>
              {t.switchLanguage}
            </button>
          </nav>
        </header>

        {!set ? (
          <TitleScreen lang={lang} onStart={start} />
        ) : (
          <main class="page">
            {/* The hidden themes open on their poster; the standard sheet goes straight to the question. */}
            {answers.length === 0 && skin !== "default" && (
              <section class="hero">
                <h1>{t.heroTitle}</h1>
                <SkinBanner skin={skin} lang={lang} />
              </section>
            )}

            {finished ? (
              <>
                {justUnlocked && <UnlockCard skin={justUnlocked} lang={lang} onRevert={() => changeSkin("default")} />}
                {summary && <PersonnelFile summary={summary} setTitle={set.title[lang]} lang={lang} onRetake={retake} />}
              </>
            ) : (
              <QuestionSheet
                key={current.question.id}
                item={current}
                set={set}
                index={index}
                total={round.length}
                lang={lang}
                zh={lang === "zh" && !original ? zh : null}
                onToggleOriginal={lang === "zh" ? () => setOriginal(!original) : undefined}
                original={original}
                picked={picked}
                onPick={pick}
              />
            )}
          </main>
        )}
      </div>

      <div class="page">
        {set && !finished && summary && (
          <section class="progress" aria-label={t.tally}>
            <ol class="pips" aria-hidden="true">
              {round.map((_, i) => (
                <li data-side={answers[i]?.side} data-current={i === index || undefined} />
              ))}
            </ol>
            <Split first={summary.first} second={summary.second} sides={set.sides} lang={lang} />
          </section>
        )}
      </div>

      <footer class="colophon">
        <p>
          {t.footerNote(
            set ? (
              <a href={set.sourceUrl} target="_blank" rel="noopener">
                {set.sourceName}
              </a>
            ) : (
              <>
                {SETS.map((s, i) => (
                  <span key={s.id}>
                    {i > 0 && (lang === "zh" ? "、" : ", ")}
                    <a href={s.sourceUrl} target="_blank" rel="noopener">
                      {s.sourceName}
                    </a>
                  </span>
                ))}
              </>
            )
          )}
        </p>
      </footer>

      {picked && current && set && (
        <NoticeDialog
          key={current.question.id}
          set={set}
          question={current.question}
          picked={picked}
          meme={current.memes[picked]}
          lang={lang}
          last={index === round.length - 1}
          onDone={next}
        />
      )}

      <dialog ref={about} class="about" closedby="any" aria-labelledby="about-title">
        <form method="dialog">
          <h2 id="about-title">{t.aboutTitle}</h2>
          {t.aboutBody.map((p) => (
            <p>{p}</p>
          ))}
          <h3 class="kicker">{t.rewardTitle}</h3>
          <div class="reward">
            <p>{t.rewardRule}</p>
            {unlocked.length < ALL_SKINS.length ? (
              <button type="button" class="link quiet" onClick={() => setUnlocked(ALL_SKINS)}>
                {t.rewardUnlock}
              </button>
            ) : (
              <Swatches skins={["default", ...ALL_SKINS]} active={skin} lang={lang} onPick={changeSkin} labelled />
            )}
          </div>
          <h3 class="kicker">{t.musicTitle}</h3>
          <p>
            <a href={track.page} target="_blank" rel="noopener">
              {track.artist} – “{track.title}” ↗
            </a>
            {t.musicCredit(track.release, track.label, track.year)}
            {track.license && (
              <>
                {t.licensed}
                <a href={track.license.url} target="_blank" rel="noopener">
                  {track.license.name}
                </a>
              </>
            )}
          </p>
          <button class="button">{t.close}</button>
        </form>
      </dialog>
    </>
  );
}

interface SheetProps {
  item: RoundItem;
  set: QuestionSet;
  index: number;
  total: number;
  lang: Language;
  /** Chinese text to show instead of the English original, once loaded. */
  zh: ChineseText | null;
  original: boolean;
  onToggleOriginal?: () => void;
  picked: SideKey | null;
  onPick: (m: SideKey) => void;
}

function QuestionSheet({ item, set, index, total, lang, zh, original, onToggleOriginal, picked, onPick }: SheetProps) {
  const t = I18N[lang];
  const q = item.question;
  const tr = zh?.translations[q.id];

  return (
    <article class="sheet">
      <header class="band">
        <span class="band-org">{t.questionOf(index + 1, total)}</span>
        <span class="band-ref">{t.topics[q.topic]}</span>
      </header>
      <div class="sheet-main">
        <h2 class="prompt" lang={tr ? "zh-CN" : "en"}>
          {tr ? tr.prompt : q.prompt}
        </h2>
        <p class="sheet-meta">
          <a href={set.sourceUrl} target="_blank" rel="noopener">
            {t.dataset}: {set.shortName} · {q.id} ↗
          </a>
          {tr && zh && <span>{t.translated(zh.translator)}</span>}
          {onToggleOriginal && (
            <button class="link" aria-pressed={original} onClick={onToggleOriginal}>
              {original ? t.showTranslation : t.showOriginal}
            </button>
          )}
        </p>

        {/* Warm the cache for whichever clip this answer is about to earn. */}
        <div hidden>
          {item.order.map((side) => {
            const m = item.memes[side];
            return m ? <video key={side} src={memeVideo(m)} preload="auto" muted /> : null;
          })}
        </div>

        <div class="options">
          {item.order.map((side, slot) => (
            <Option
              key={side}
              letter={slot === 0 ? "A" : "B"}
              html={tr ? tr.answers[side] : q.answers[side].html}
              lang={lang}
              textLang={tr ? "zh-CN" : "en"}
              side={picked === side ? side : undefined}
              dim={Boolean(picked && picked !== side)}
              disabled={Boolean(picked)}
              onPick={() => onPick(side)}
            />
          ))}
        </div>
      </div>
    </article>
  );
}

interface OptionProps {
  letter: "A" | "B";
  html: string;
  lang: Language;
  textLang: string;
  side?: SideKey;
  dim: boolean;
  disabled: boolean;
  onPick: () => void;
}

function Option({ letter, html, lang, textLang, side, dim, disabled, onPick }: OptionProps) {
  const t = I18N[lang];
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);
  const answer = useRef<HTMLDivElement>(null);
  const arrow = letter === "A" ? "ArrowLeft" : "ArrowRight";
  const arrowKey = letter === "A" ? "←" : "→";

  // Offer "read in full" only when the answer is actually cut off at this screen size. Measure once
  // before the first paint so the link doesn't appear a frame later and push the button down.
  useLayoutEffect(() => {
    const el = answer.current;
    if (!el) return;
    setClipped(el.scrollHeight > el.clientHeight + 2);
    let frame = 0;
    // Measure in the next frame: reacting inside the observer callback would trip a resize loop.
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setClipped(el.scrollHeight > el.clientHeight + 2));
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [html]);

  return (
    <section class="option" data-side={side} data-dim={dim || undefined} data-open={open || undefined} data-clipped={clipped || undefined} aria-label={letter}>
      {/* Pre-rendered at build time from dataset Markdown, with raw HTML escaped (see lib/markdown.ts). */}
      <div class="answer" ref={answer} lang={textLang} dangerouslySetInnerHTML={{ __html: html }} />
      <div class="option-foot">
        <button class="link more" aria-expanded={open} hidden={!clipped && !open} onClick={() => setOpen(!open)}>
          {open ? t.collapse : t.expand}
        </button>
        <button class="button pick" disabled={disabled} onClick={onPick} aria-keyshortcuts={`${letter} ${arrow}`} title={t.keyHint(arrowKey, letter)}>
          {t.pick(letter)}
          <kbd class="keys" aria-hidden="true">
            {arrowKey}
          </kbd>
        </button>
      </div>
    </section>
  );
}

/** Small colour chips, one per theme: a theme switch that looks like the themes it switches to. */
function Swatches({
  skins,
  active,
  lang,
  onPick,
  labelled = false
}: {
  skins: Skin[];
  active: Skin;
  lang: Language;
  onPick: (s: Skin) => void;
  labelled?: boolean;
}) {
  const t = I18N[lang];
  return (
    <div class="swatches" role="group" aria-label={t.skin} data-labelled={labelled || undefined}>
      {skins.map((s) => (
        <button
          type="button"
          key={s}
          class="swatch-button"
          aria-pressed={active === s}
          title={t.skins[s]}
          aria-label={labelled ? undefined : t.skins[s]}
          onClick={() => onPick(s)}
        >
          <span class="swatch" data-swatch={s} aria-hidden="true" />
          {labelled && <span>{t.skins[s]}</span>}
        </button>
      ))}
    </div>
  );
}

/** Speaker glyph after Lucide's volume-2 / volume-x (ISC). */
function SpeakerIcon({ on }: { on: boolean }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" />
      {on ? (
        <>
          <path d="M16 9a5 5 0 0 1 0 6" />
          <path d="M19.364 18.364a9 9 0 0 0 0-12.728" />
        </>
      ) : (
        <path d="m22 9-6 6m0-6 6 6" />
      )}
    </svg>
  );
}
