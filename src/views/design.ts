import { db, totalKnown } from "../db";
import { enc, esc, furiganaHtml, html, likeEsc } from "../html";
import { findImage } from "../images";
import { MAX_SCORE, MIN_SCORE, masteryFor } from "../mastery";
import { phrasesPerKanji, phraseMorePerClick } from "../settings";
import { kanjiScreenshotCount, kanjiScreenshots, shotThumbUrl } from "../screenshots";
import { markdownHtml } from "../markdown";
import { shotViewerUrl } from "./screenshots";
import { requestContext } from "../prefs";
import { storyHtml } from "../story";
import type { Kanji, Word } from "../types";
import { jlptPriority, keywordText, meaningsText, readingList, splitKanjiMarker, type Priority } from "./shared";
import { messagePage } from "./message";
import { layout } from "./layout";
import { readFile } from "node:fs/promises";

const strokeOrderSvg = async (literal: string) => {
  const chars = [...literal.trim()];
  if (chars.length !== 1) return null;
  const key = chars[0].codePointAt(0)!.toString(16).padStart(5, "0");
  let raw: string;
  try {
    raw = await readFile(new URL(`../../data/stroke-order/${key}.svg`, import.meta.url), "utf8");
  } catch {
    return null;
  }
  const start = raw.indexOf("<svg");
  const end = raw.lastIndexOf("</svg>");
  if (start < 0 || end < 0) return null;
  return raw
    .slice(start, end + 6)
    .replace(/width="109"\s+height="109"/, "")
    .replace("<svg ", `<svg role="img" aria-label="Stroke order for ${esc(chars[0])}" `);
};

const dueLabel = (due: string | null) => {
  if (!due) return "Due now";
  const [y, m, d] = due.split("-").map(Number);
  if (!y || !m || !d) return `Due ${due}`;
  const now = new Date();
  const days = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  if (days === 0) return "Due today";
  return days > 0 ? `Due in ${days} ${days === 1 ? "day" : "days"}` : `Due ${-days} ${-days === 1 ? "day" : "days"} ago`;
};

const firstSense = (s: unknown) => {
  const text = String(s ?? "").replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  return text.split(";")[0].trim().slice(0, 58);
};

const priorityInfo = (p: Priority): { icon: string; label: string } =>
  p === "high" ? { icon: "↑↑", label: "High" } :
  p === "medium" ? { icon: "↑", label: "Medium" } :
  p === "low" ? { icon: "", label: "Low" } : { icon: "", label: "Lowest" };

export const levelBadge = (label: string, p: Priority) => {
  const info = priorityInfo(p);
  return `<span class="badge" title="Priority ${info.label}" aria-label="${esc(label)}, priority ${info.label}">${esc(label)}${info.icon ? ` <span class="prio">${info.icon}</span>` : ""}</span>`;
};

export type Phrase = { id: number; japanese: string; english: string; japanese_furigana: string };

export const phraseListHtml = (phrases: Phrase[]) =>
  phrases.map((p) => `<a class="phrase" href="/?q=${enc(p.japanese)}" aria-label="Search for ${esc(p.japanese)}">
          <div class="phrase-jp">${p.japanese_furigana}</div>
          <div class="phrase-en">${esc(p.english)}</div>
        </a>`).join("");

export async function kanjiRedesignView(literal: string, base: string, q = "") {
  const k = db.query(`SELECT * FROM kanjis WHERE literal = ?`).get(literal) as Kanji | null;
  if (!k) return null;

  const img = await findImage(k.literal);
  const strokeSvg = await strokeOrderSvg(k.literal);
  const known = totalKnown();
  const score = Math.round(Number(k.score ?? 0) || 0);
  const label = masteryFor(score).label;
  const pct = Math.round(((score - MIN_SCORE) / (MAX_SCORE - MIN_SCORE)) * 100);
  const comps = [...new Set(String(k.components ?? "").split(/[;、,\s]+/).filter(Boolean))];
  const compKw = new Map(
    comps.length
      ? (db.query(`SELECT literal, keyword FROM kanjis WHERE literal IN (${comps.map(() => "?").join(",")})`).all(...comps) as { literal: string; keyword: string | null }[])
          .map((r) => [r.literal, keywordText(r.keyword)])
      : [],
  );
  const compFor = (db.query(`SELECT literal, keyword, jlpt, added, unfinished, low_priority, components FROM kanjis WHERE components LIKE ? ESCAPE '\\' AND literal != ? ORDER BY COALESCE(added,0) DESC, COALESCE(jlpt,0) DESC`)
    .all(`%${likeEsc(k.literal)}%`, k.literal) as (Pick<Kanji, "literal" | "keyword" | "jlpt" | "added" | "unfinished" | "low_priority"> & { components: string | null })[])
    .filter((r) => String(r.components ?? "").split(/[;、,\s]+/).includes(k.literal));
  const addedWords = db.query(`SELECT w.*, 1 AS added
    FROM ref.word_rows w
    JOIN user_word_added u ON u.word_id = w.id
    WHERE w.kanji LIKE ? ESCAPE '\\'
    ORDER BY w.is_common DESC, w.kanji`)
    .all(`%${likeEsc(k.literal)}%`) as Word[];
  const suggestedWords = addedWords.length < 3
    ? db.query(`SELECT w.*, 0 AS added
        FROM ref.word_rows w
        WHERE w.kanji LIKE ? ESCAPE '\\'
          AND NOT EXISTS (SELECT 1 FROM user_word_added u WHERE u.word_id = w.id)
          AND (w.is_common = 1 OR (w.jlpt BETWEEN 4 AND 5))
        ORDER BY w.is_common DESC, w.jlpt DESC, w.freq_wiki IS NULL, w.freq_wiki, w.kanji
        LIMIT 5`)
        .all(`%${likeEsc(k.literal)}%`) as Word[]
    : [];
  const shotCount = kanjiScreenshotCount(k.literal);
  const shots = shotCount ? kanjiScreenshots(k.literal, shotCount) : [];
  const visibleShots = shots.slice(0, 6);
  const shotBack = `/kanji/${enc(k.literal)}${q ? `?q=${enc(q)}` : ""}`;
  const carouselData = JSON.stringify(shots.map((shot) => ({
    id: shot.id,
    hash: shot.hash,
    japanese: shot.japanese,
    japanese_furigana: shot.japanese_furigana,
    english: shot.english,
    position: shot.position,
    analysis_html: markdownHtml(shot.analysis),
  }))).replace(/</g, "\\u003c");
  const shotsCard = visibleShots.length ? `<div class="card" style="grid-column:span 12">
    <div class="cardhead"><h3 class="h3">Screenshots</h3><span class="badge">${shotCount}</span></div>
    <div class="shot-kanji-list">
      ${visibleShots.map((shot) => `<a class="shot-kanji-item" data-shot-id="${shot.id}" href="${shotViewerUrl(shot.id, shotBack)}" target="_blank" rel="noopener noreferrer">
        <span class="shot-kanji-thumb"><img src="${shotThumbUrl(shot.id, shot.hash)}" alt="Screenshot #${shot.id}" loading="lazy">${shot.analysis.trim() ? `<span class="shot-kanji-flag" title="This screenshot has an analysis">Analysis</span>` : ""}</span>
        <span class="shot-kanji-text"><span class="shot-jp">${furiganaHtml(shot.japanese, shot.japanese_furigana)}</span>${shot.english ? `<span class="shot-en">${esc(shot.english)}</span>` : ""}</span>
      </a>`).join("")}
    </div>
    ${shotCount > visibleShots.length ? `<div class="shot-more"><a class="pill ghost sm" data-carousel-all href="/screenshot?kanji=${enc(k.literal)}">+${shotCount - visibleShots.length} more</a></div>` : ""}
    <script type="application/json" id="shot-carousel-data">${carouselData}</script>
    <script src="/js/screenshot-carousel.js" defer></script>
  </div>` : "";
  const wordCount = db.query(`SELECT COUNT(*) AS n FROM ref.word_forms WHERE form LIKE ? ESCAPE '\\'`)
    .get(`%${likeEsc(k.literal)}%`) as { n: number };
  const hasWords = wordCount.n > 0;
  const phraseLimit = phrasesPerKanji();
  const phraseMore = phraseMorePerClick();
  const phrases = db.query(`SELECT id, japanese, english, japanese_furigana
    FROM phr.phrases
    WHERE japanese LIKE ? ESCAPE '\\' AND japanese_furigana IS NOT NULL
    ORDER BY hardest_jlpt DESC, length(japanese), id
    LIMIT ?`)
    .all(`%${likeEsc(k.literal)}%`, phraseLimit) as Phrase[];
  const phraseTotal = (db.query(`SELECT COUNT(*) AS n
    FROM phr.phrases
    WHERE japanese LIKE ? ESCAPE '\\' AND japanese_furigana IS NOT NULL`)
    .get(`%${likeEsc(k.literal)}%`) as { n: number }).n;
  const remainingPhrases = Math.max(0, phraseTotal - phrases.length);
  const phraseMoreHtml = remainingPhrases > 0
    ? `<div class="phrase-more"><button class="pill ghost sm" type="button" data-phrase-more data-literal="${esc(k.literal)}" data-offset="${phrases.length}" data-batch="${phraseMore}" data-total="${phraseTotal}">${remainingPhrases > phraseMore ? `Show ${phraseMore} more` : `Show last ${remainingPhrases}`}</button></div>`
    : "";
  const history = db.query(`SELECT date, "before" AS b, "after" AS a, type FROM review_history WHERE kanji = ? ORDER BY date DESC, id DESC`).all(k.literal) as { date: string; b: number; a: number; type: string }[];

  const meaningLine = meaningsText(k.meanings);
  const added = k.added === 1;
  const unfinished = k.unfinished === 1;
  const heroState = added ? (unfinished ? " hero-unfinished" : " hero-added") : "";
  const editHref = `/kanji/${enc(k.literal)}?${q ? `q=${enc(q)}&` : ""}edit=1`;
  const pageHref = `${base}/${enc(k.literal)}${q ? `?q=${enc(q)}` : ""}`;
  const badges = [
    k.jlpt ? levelBadge(`JLPT N${k.jlpt}`, jlptPriority(Number(k.jlpt), known)) : "",
  ].join("");
  const linkKanji = k.literal.trim();

  const compChips = comps.length
    ? comps.map((c) => {
        const kw = compKw.get(c) ?? "";
        return `<a class="comp" href="${base}/${enc(c)}${q ? `?q=${enc(q)}` : ""}"><b>${esc(c)}</b>${kw ? `<span>${esc(kw)}</span>` : ""}</a>`;
      }).join("")
    : "";
  const componentFor = compFor.length
    ? compFor.map((r) => {
        const state = r.added === 1 ? (r.unfinished === 1 ? " unf" : " in") : "";
        const kw = keywordText(r.keyword);
        const low = r.low_priority === 1 ? " lowpriority" : "";
        return `<a class="comp${state}${low}" href="${base}/${enc(r.literal)}${q ? `?q=${enc(q)}` : ""}"${low ? ` title="Low priority"` : ""}><b>${esc(r.literal)}</b>${kw ? `<span>${esc(kw)}</span>` : ""}</a>`;
      }).join("")
    : `<span class="sub">Nothing else uses it.</span>`;

  // Related and other forms hold kanji lists, usually separated by semicolons.
  // Link the characters the database knows and leave the rest as plain text.
  // Radical and compatibility variants (⼩ U+2F29 for 小 U+5C0F, often pasted
  // from a radical list) resolve through their NFKC form, so they still link to
  // the kanji page; the value is shown exactly as it was entered.
  const linkedKanji = (value: string | null) => {
    const tokens = [...new Set(String(value ?? "").split(/[\s;、,]+/).map((t) => t.trim()).filter(Boolean))];
    if (!tokens.length) return null;
    const variants = tokens.map((t) => {
      const nfkc = t.normalize("NFKC");
      return nfkc && nfkc !== t ? [t, nfkc] : [t];
    });
    const literals = [...new Set(variants.flat())];
    const known = new Set(
      (db.query(`SELECT literal FROM kanjis WHERE literal IN (${literals.map(() => "?").join(",")})`).all(...literals) as { literal: string }[])
        .map((r) => r.literal),
    );
    return tokens.map((t, i) => {
      const target = variants[i].find((v) => known.has(v));
      return target
        ? `<a class="kl" href="${base}/${enc(target)}${q ? `?q=${enc(q)}` : ""}">${esc(t)}</a>`
        : `<span class="kl off">${esc(t)}</span>`;
    }).join("");
  };

  const details = [
    ["On readings", k.onReadings ? readingList(k.onReadings) : null],
    ["Kun readings", k.kunReadings ? readingList(k.kunReadings) : null],
    ["Strokes", k.strokes], ["Grade", k.grade], ["JLPT", k.jlpt ? `N${k.jlpt}` : null],
    ["Frequency", k.frequency ? `#${k.frequency}` : null],
    ["Related", linkedKanji(k.related)],
    ["Other forms", linkedKanji(k.other_forms)],
  ].map(([lab, val]) => `<div class="detail"><span>${lab}</span><b>${val ?? "–"}</b></div>`).join("");

  const typeLabel: Record<string, string> = { bad: "Bad", neutral: "Neutral", good: "Good", easy: "Easy" };
  const typeDot: Record<string, string> = { bad: "red", neutral: "grey", good: "cyan", easy: "green" };
  const hRow = (h: { date: string; b: number; a: number; type: string }) =>
    `<div class="hrow"><i class="dot ${typeDot[h.type] ?? "grey"}"></i><span class="hdate">${esc(String(h.date).slice(0, 10))}</span><span class="htype">${esc(typeLabel[h.type] ?? h.type)}</span><b>${h.b} → ${h.a}</b></div>`;
  const shownHistory = history.slice(0, 5);
  const moreHistory = history.slice(5);

  const exRow = (w: Word) => {
    const text = splitKanjiMarker(w.kanji ?? "").text;
    const kana = String(w.kana ?? "").split(";")[0];
    const inList = w.added === 1;
    return `<div class="exrow" id="w${w.id}">
  <a class="exword" href="/?q=${enc(text)}" aria-label="Search for ${esc(text)}">${esc(text)}</a>
  <div class="exkana">${esc(kana)}</div>
  <div class="exmean" title="${esc(meaningsText(w.meanings))}">${esc(firstSense(w.meanings))}</div>
  ${w.jlpt ? `<span class="badge">N${esc(w.jlpt)}</span>` : ""}
  ${w.freq_wiki ? `<span class="badge">#${esc(w.freq_wiki)}</span>` : ""}
  <form method="post" action="/words/${w.id}/toggle"><input type="hidden" name="back" value="${esc(pageHref)}"><button class="pill ${inList ? "ghost rem" : "dark"} sm" type="submit">${inList ? "Remove" : "Add"}</button></form>
</div>`;
  };

  const body = `
<div class="grid" style="margin-top:18px">
  <div class="card hero${heroState}" style="grid-column:span 12">
    <div class="heroimg">
      ${img ? `<div class="pic"><img src="/img/${enc(k.literal)}" alt="${esc(k.literal)}"></div>` : `<div class="noimg">No image yet</div>`}
    </div>
    <div class="herobody">
      <div class="heroheader">
        <div class="herolinks">
          <a class="badge ext" href="https://www.kanshudo.com/kanji/${enc(linkKanji)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(linkKanji)} on Kanshudo">kanshudo</a>
          <a class="badge ext" href="https://en.wiktionary.org/wiki/${enc(linkKanji)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(linkKanji)} on Wiktionary">wiki</a>
        </div>
        <div class="badges">${badges}</div>
      </div>
      <div class="herotop">
        <div class="heroid">
          <div class="kbig">${esc(k.literal)}</div>
        </div>
        <div class="heroinfo">
          <div class="kw">${esc(keywordText(k.keyword)) || "No keyword yet"}</div>
          <div class="kmean">${esc(meaningLine)}</div>
          ${compChips ? `<div class="comps">${compChips}</div>` : ""}
        </div>
      </div>
      <div class="herostory">
        <div class="story"><span class="story-label">Story</span>${k.story ? storyHtml(k.story).replace(/\n/g, "<br>") : "No story yet."}</div>
      </div>
      <div class="herofoot">${base === "/kanji" ? `<form method="post" action="/kanji/${enc(k.literal)}/toggle"><input type="hidden" name="back" value="${esc(pageHref)}"><button class="pill ${added ? "ghost rem" : "dark"} sm" type="submit">${added ? "Remove" : "Add"}</button></form>` : ""}<a class="pill ghost sm" href="${editHref}">Edit</a></div>
    </div>
  </div>

  <div class="card" style="grid-column:span 6">
    <div class="cardhead"><h3 class="h3">Details</h3></div>
    <div class="details">${details}</div>
  </div>

  <div class="card" style="grid-column:span 3;display:flex;flex-direction:column">
    <div class="cardhead"><h3 class="h3">Stroke order</h3>${strokeSvg ? `<button class="pill ghost sm stroke-play" type="button" hidden aria-label="Play stroke order animation">Play</button>` : ""}</div>
    <div class="stroke-card">${strokeSvg ? `<div class="stroke-order">${strokeSvg}</div>` : `<span class="sub">No stroke-order diagram.</span>`}</div>
  </div>

  <div class="card statcard" style="grid-column:span 3;display:flex;flex-direction:column">
    <div class="cardhead"><h3 class="h3">Review history</h3></div>
    <div style="display:flex;align-items:flex-end;gap:8px;margin-top:10px">
      <span class="scorebig">${score}</span><span style="color:var(--muted);font-size:11px;padding-bottom:7px">/ ${MAX_SCORE}</span>
    </div>
    <div class="sub" style="margin-top:3px">${esc(label)} · ${esc(dueLabel(k.due_date ?? null))}</div>
    <div class="seg" style="height:8px;margin:10px 0 8px"><i style="width:${pct}%;background:var(--cyan)"></i></div>
    <div class="sub">${k.last_reviewed ? `Last reviewed ${esc(String(k.last_reviewed).slice(0, 10))}` : "Never reviewed"}</div>
    ${history.length
      ? shownHistory.map(hRow).join("") + (moreHistory.length ? `<details class="hmore"><summary>Show ${moreHistory.length} more</summary>${moreHistory.map(hRow).join("")}</details>` : "")
      : `<div class="sub" style="padding:6px 0">No reviews yet.</div>`}
  </div>

  <div class="card" style="grid-column:span 9;display:flex;flex-direction:column">
    <div class="cardhead"><h3 class="h3">Examples in your list</h3><span class="badge">${addedWords.length} added</span></div>
    ${addedWords.length ? addedWords.map(exRow).join("") : `<div class="sub" style="padding:6px 0">No examples in your list yet.</div>`}
    ${suggestedWords.length ? `<div class="suggested-words"><div class="suggest-head"><h4>Suggested words</h4><span class="sub">Up to 5</span></div>${suggestedWords.map(exRow).join("")}</div>` : ""}
    <div class="exfoot">${hasWords ? `<a class="pill ghost sm" href="/?q=${enc(k.literal)}&type=words&record=1">${addedWords.length ? "Find more words" : "Find words"}</a>` : `<span class="sub">There are no examples for this character.</span>`}</div>
  </div>

  <div class="card" style="grid-column:span 3">
    <div class="cardhead"><h3 class="h3">Component for</h3><span class="badge">${compFor.length} kanji</span></div>
    <div class="comps" style="margin-top:12px">${componentFor}</div>
  </div>

  <div class="card" style="grid-column:span 12">
    <div class="cardhead"><h3 class="h3">Example phrases</h3><span class="badge" id="phrase-count">${phrases.length}${phraseTotal > phrases.length ? ` of ${phraseTotal}` : ""}</span></div>
    ${phrases.length
      ? `<div class="phrase-list" id="phrase-list">${phraseListHtml(phrases)}</div>${phraseMoreHtml}`
      : `<div class="sub" style="padding:6px 0">No example phrases yet.</div>`}
  </div>

  ${shotsCard}
</div>
${strokeSvg ? `<script src="/js/stroke.js" defer></script>` : ""}
${phraseMoreHtml ? `<script src="/js/phrase-more.js" defer></script>` : ""}`;

  return { title: `${k.literal} — Kanji`, body };
}

export async function designKanjiPage(literal: string) {
  const theme = requestContext.getStore()?.theme ?? "light";
  const back = `/design/kanji/${enc(literal)}`;
  const view = await kanjiRedesignView(literal, "/design/kanji");
  if (!view) return messagePage("Kanji not found", `“${literal}” is not in the database.`, 404);
  return html(layout(view.title, view.body, { theme, back, lab: true }));
}
